// The Voice plugin's web facet:
// 1. Composer dictation button (`slot: "controls"`, + ⌘K "Dictate (Voice)" command) with cached MediaStream reuse
//    (avoids repeated WKWebView permission prompts) and pause-chunked live streaming via warm `voice serve`.
// 2. Live scrolling waveform bar (`slot: "below"`) right in the composer area while recording/transcribing.
// 3. Read-aloud button in `AnswerFoot`: sends any finished assistant answer to `voice serve` Kokoro TTS.

import { Button, Composer, IconButton, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	Components,
	command,
	componentOf,
	StopCircleIcon,
	useAction,
	useCommand,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	AnswerFoot,
	type AnswerFootProps,
	type ComposerButtonProps,
	composerPart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { POLISH_PRESETS, type PolishPresetId, VoiceDaemon } from "./contract.ts";
import { messages } from "./messages.ts";
import { voicePlugin } from "./plugin.ts";
import styles from "./voice.module.css";

const NO_READ = [] as const;
const PARAMS = {} as const;
const TARGET_SAMPLE_RATE = 16_000;
const WAVE_BAR_COUNT = 32;

const DictateCommand: Command = {
	id: voicePlugin.id("dictate"),
	title: messages.message("dictate"),
};

type WaveSample = { readonly level: number; readonly speech: boolean };

const POLISH_STORAGE_KEY = "rgbkrk.voice.polishModel";

function readSavedPolishModel(): PolishPresetId {
	try {
		const saved = window.localStorage.getItem(POLISH_STORAGE_KEY);
		if (saved && POLISH_PRESETS.some((p) => p.id === saved)) return saved as PolishPresetId;
	} catch {
		// Ignore storage access errors.
	}
	return POLISH_PRESETS[0].id;
}

function savePolishModel(model: PolishPresetId): void {
	try {
		window.localStorage.setItem(POLISH_STORAGE_KEY, model);
	} catch {
		// Ignore storage access errors.
	}
}

type LiveVoiceSnapshot = {
	readonly sessionKey: string | null;
	readonly state: "idle" | "recording" | "transcribing" | "polishing";
	readonly elapsed: number;
	readonly inFlight: number;
	readonly bars: readonly WaveSample[];
	readonly polishModel: PolishPresetId;
	readonly onPolishChange: ((model: PolishPresetId) => void) | null;
	readonly onStop: (() => void) | null;
	readonly onCancel: (() => void) | null;
};

const EMPTY_BARS: readonly WaveSample[] = Array.from({ length: WAVE_BAR_COUNT }, () => ({
	level: 0.08,
	speech: false,
}));

const IDLE_SNAPSHOT: LiveVoiceSnapshot = {
	sessionKey: null,
	state: "idle",
	elapsed: 0,
	inFlight: 0,
	bars: EMPTY_BARS,
	polishModel: POLISH_PRESETS[0].id,
	onPolishChange: null,
	onStop: null,
	onCancel: null,
};

let liveSnapshot: LiveVoiceSnapshot = IDLE_SNAPSHOT;
const listeners = new Set<() => void>();

function setLiveSnapshot(next: LiveVoiceSnapshot): void {
	liveSnapshot = next;
	for (const listener of listeners) listener();
}

function subscribeLive(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function getLiveSnapshot(): LiveVoiceSnapshot {
	return liveSnapshot;
}

/**
 * Cached MediaStream reused across dictation clicks within the same page session.
 * Prevents WKWebView from re-prompting for microphone permission on every click.
 */
let cachedMicStream: MediaStream | null = null;

async function acquireMicStream(): Promise<MediaStream> {
	if (cachedMicStream !== null && cachedMicStream.active) {
		const tracks = cachedMicStream.getAudioTracks();
		if (tracks.length > 0 && tracks.every((track) => track.readyState === "live")) {
			for (const track of tracks) track.enabled = true;
			return cachedMicStream;
		}
	}
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
	});
	cachedMicStream = stream;
	return stream;
}

function muteMicStream(stream: MediaStream): void {
	for (const track of stream.getAudioTracks()) {
		track.enabled = false;
	}
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, DictateCommand);
	composerPart(self, {
		slot: "controls",
		part: voicePlugin.id("dictate"),
		component: DictateButton,
	});
	composerPart(self, {
		slot: "below",
		part: voicePlugin.id("waveform"),
		component: DictateWaveformBar,
	});
	self.contribute(Components, [componentOf(AnswerFoot, VoiceAnswerFoot, { replaces: true })]);
});

/** Crisp 18px microphone SVG matching Elanor's icon sizing. */
function MicSvg() {
	return (
		<svg aria-hidden="true" fill="none" height="18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width="18">
			<rect height="11" rx="3" width="6" x="9" y="3" />
			<path d="M5 11a7 7 0 0 0 14 0" />
			<line x1="12" x2="12" y1="18" y2="21" />
			<line x1="8" x2="16" y1="21" y2="21" />
		</svg>
	);
}

/** Crisp 16px speaker SVG for Read Aloud. */
function SpeakerSvg() {
	return (
		<svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width="16">
			<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
			<path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
			<path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
		</svg>
	);
}

/** Downsamples mono Float32 chunks from `sourceRate` to `targetRate` and encodes as little-endian Int16 PCM base64. */
function encodePcm16Base64(chunks: readonly Float32Array[], sourceRate: number, targetRate: number): string {
	let totalLen = 0;
	for (const c of chunks) totalLen += c.length;
	if (totalLen === 0) return "";

	const merged = new Float32Array(totalLen);
	let offset = 0;
	for (const c of chunks) {
		merged.set(c, offset);
		offset += c.length;
	}

	const ratio = sourceRate / targetRate;
	const outLen = Math.max(1, Math.floor(merged.length / ratio));
	const bytes = new Uint8Array(outLen * 2);
	const view = new DataView(bytes.buffer);
	for (let i = 0; i < outLen; i += 1) {
		const srcPos = i * ratio;
		const idx = Math.floor(srcPos);
		const frac = srcPos - idx;
		const s0 = merged[idx] ?? 0;
		const s1 = merged[Math.min(idx + 1, merged.length - 1)] ?? s0;
		const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
		const int16 = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
		view.setInt16(i * 2, int16, true);
	}

	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
	}
	return btoa(binary);
}

/** Formats elapsed seconds as `m:ss`. */
function formatElapsed(seconds: number): string {
	const m = Math.floor(seconds / 60);
	const s = seconds % 60;
	return `${m}:${String(s).padStart(2, "0")}`;
}

/** Removes common Whisper silence artifacts so quiet pauses don't insert junk. */
function cleanTranscript(raw: string, shortChunk: boolean): string {
	const text = raw.replace(/\s+/g, " ").trim();
	if (text === "") return "";
	if (/^(\[.*\]|\(.*\)|\.+|,+|-+)$/.test(text)) return "";
	if (shortChunk && /^(you|thank you|thanks|thanks for watching|bye|okay|oh|uh|um)[.!?]?$/i.test(text)) {
		return "";
	}
	return text;
}

/** Computes RMS energy of a Float32 audio chunk. */
function chunkRms(samples: Float32Array): number {
	let sum = 0;
	for (let i = 0; i < samples.length; i += 1) {
		const v = samples[i]!;
		sum += v * v;
	}
	return Math.sqrt(sum / Math.max(1, samples.length));
}

const PAUSE_FLUSH_MS = 650;
const MIN_SPEECH_MS = 350;
const MAX_PHRASE_MS = 12_000;
const MAX_FULL_PASS_MS = 90_000;
const PRE_ROLL_CHUNKS = 3;

type RecorderSession = {
	readonly stream: MediaStream;
	readonly context: AudioContext;
	readonly source: MediaStreamAudioSourceNode;
	readonly processor: ScriptProcessorNode;
	readonly sampleRate: number;
	preRoll: Float32Array[];
	phraseChunks: Float32Array[];
	/** Full continuous audio from first detected speech to Stop, used for Pass 2 clean full-context re-transcription. */
	fullChunks: Float32Array[];
	fullMs: number;
	everHadSpeech: boolean;
	hasSpeech: boolean;
	speechMs: number;
	phraseMs: number;
	silenceMs: number;
	noiseFloor: number;
	cancelled: boolean;
};

function whereKey(where: ComposerButtonProps["where"]): string {
	return `${where.workspace}:${where.session ?? ""}:${where.conversation ?? ""}`;
}

/** Live waveform strip rendered in the composer's `below` slot while recording or finishing transcription. */
function DictateWaveformBar({ where }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const snap = useSyncExternalStore(subscribeLive, getLiveSnapshot);
	const myKey = whereKey(where);
	if (snap.state === "idle" || snap.sessionKey !== myKey) return null;

	return (
		<div className={styles.waveBar} data-voice-waveform="">
			<span className={styles.waveStatus}>
				{snap.state === "recording" ? <span className={styles.pulse} /> : null}
				{formatElapsed(snap.elapsed)}
			</span>
			<div aria-hidden="true" className={styles.bars}>
				{snap.bars.map((bar, idx) => (
					<span
						className={styles.bar}
						data-speech={bar.speech ? "true" : undefined}
						key={idx}
						style={{ height: `${Math.round(Math.max(12, Math.min(100, bar.level * 100)))}%` }}
					/>
				))}
			</div>
			{snap.state === "polishing" ? (
				<span className={styles.waveBadge}>{t("polishing")}</span>
			) : snap.inFlight > 0 || snap.state === "transcribing" ? (
				<span className={styles.waveBadge}>{t("transcribing")}</span>
			) : null}
			{snap.state === "recording" ? (
				<div className={styles.waveActions}>
					<label className={styles.polishGroup}>
						<span className={styles.polishLabel}>Polish on stop:</span>
						<select
							aria-label="Polish on stop"
							className={styles.polishSelect}
							onChange={(event) => snap.onPolishChange?.(event.target.value as PolishPresetId)}
							value={snap.polishModel}
						>
							{POLISH_PRESETS.map((preset) => (
								<option key={preset.id} value={preset.id}>
									{preset.label}
								</option>
							))}
						</select>
					</label>
					<Button density="compact" hierarchy="tertiary" onClick={() => snap.onCancel?.()}>
						Esc
					</Button>
					<Button density="compact" onClick={() => snap.onStop?.()}>
						Stop
					</Button>
				</div>
			) : null}
		</div>
	);
}

/** Composer mic button with 2-pass dictation: live pause-chunked streaming + full-audio cleanup pass on Stop. */
function DictateButton({ where, insert, focus }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const myKey = whereKey(where);
	const composerActions = Composer.useActions();
	const daemon = useHeld(VoiceDaemon, PARAMS, NO_READ);
	const action = useAction(daemon.kind === "ready" ? daemon.held : undefined);

	const [state, setState] = useState<"idle" | "recording" | "transcribing" | "polishing">("idle");
	const [polishModel, setPolishModel] = useState<PolishPresetId>(() => readSavedPolishModel());
	const polishModelRef = useRef(polishModel);
	polishModelRef.current = polishModel;
	const [error, setError] = useState<string | null>(null);
	const recorderRef = useRef<RecorderSession | null>(null);
	const queueRef = useRef<Promise<void>>(Promise.resolve());
	const insertedChunksRef = useRef(0);
	const inFlightRef = useRef(0);
	const barsRef = useRef<WaveSample[]>([...EMPTY_BARS]);
	const elapsedRef = useRef(0);

	const latestRef = useRef({ daemon, action, insert, composerActions, t, myKey });
	latestRef.current = { daemon, action, insert, composerActions, t, myKey };

	const onPolishChange = useCallback((next: PolishPresetId) => {
		polishModelRef.current = next;
		setPolishModel(next);
		savePolishModel(next);
		if (liveSnapshot.state !== "idle") {
			setLiveSnapshot({ ...liveSnapshot, polishModel: next });
		}
	}, []);

	const publish = useCallback(
		(
			nextState: "idle" | "recording" | "transcribing" | "polishing",
			onStop: (() => void) | null = liveSnapshot.onStop,
			onCancel: (() => void) | null = liveSnapshot.onCancel,
		) => {
			if (nextState === "idle") {
				setLiveSnapshot(IDLE_SNAPSHOT);
				return;
			}
			setLiveSnapshot({
				sessionKey: latestRef.current.myKey,
				state: nextState,
				elapsed: elapsedRef.current,
				inFlight: inFlightRef.current,
				bars: [...barsRef.current],
				polishModel: polishModelRef.current,
				onPolishChange,
				onStop,
				onCancel,
			});
		},
		[onPolishChange],
	);

	const enqueueTranscribe = useCallback(
		(chunks: readonly Float32Array[], sampleRate: number, shortChunk: boolean) => {
			const pcmBase64 = encodePcm16Base64(chunks, sampleRate, TARGET_SAMPLE_RATE);
			if (pcmBase64 === "") return;
			inFlightRef.current += 1;
			if (liveSnapshot.state !== "idle") publish(liveSnapshot.state);
			queueRef.current = queueRef.current.then(async () => {
				try {
					const { daemon: curDaemon, action: curAction, insert: curInsert } = latestRef.current;
					if (curDaemon.kind !== "ready") return;
					const result = await curAction.run((ctx) =>
						curDaemon.held.plain.transcribe({ pcmBase64, sampleRate: TARGET_SAMPLE_RATE }, ctx),
					);
					if (result.kind === "failed") {
						setError(result.error);
						return;
					}
					const text = cleanTranscript(result.value.text, shortChunk);
					if (text !== "") {
						insertedChunksRef.current += 1;
						curInsert(text);
					}
				} finally {
					inFlightRef.current = Math.max(0, inFlightRef.current - 1);
					if (liveSnapshot.state !== "idle") publish(liveSnapshot.state);
				}
			});
		},
		[publish],
	);

	const cleanupRecorder = useCallback((cancel: boolean): RecorderSession | null => {
		const rec = recorderRef.current;
		recorderRef.current = null;
		if (rec === null) return null;
		rec.cancelled = cancel;
		try {
			rec.processor.disconnect();
			rec.source.disconnect();
		} catch {
			// Ignore disconnect errors during teardown.
		}
		// Keep the stream cached and muted so WKWebView does not re-prompt for permission on the next click.
		muteMicStream(rec.stream);
		void rec.context.close().catch(() => {});
		return rec;
	}, []);

	useEffect(() => {
		return () => {
			cleanupRecorder(true);
			if (liveSnapshot.sessionKey === latestRef.current.myKey) {
				setLiveSnapshot(IDLE_SNAPSHOT);
			}
		};
	}, [cleanupRecorder]);

	const cancelRecording = useCallback(() => {
		cleanupRecorder(true);
		setState("idle");
		publish("idle", null, null);
	}, [cleanupRecorder, publish]);

	const stopAndTranscribe = useCallback(async () => {
		const rec = cleanupRecorder(false);
		if (rec === null) {
			setState("idle");
			publish("idle", null, null);
			return;
		}
		setState("transcribing");
		publish("transcribing", null, null);

		// Wait for any in-flight live streaming chunks to finish first so undo count is exact.
		await queueRef.current;

		// Pass 2: run one clean full-audio Whisper pass over the entire continuous recording (no mid-sentence chunk cuts),
		// then Pass 3 (optional): send the audio + Whisper draft to the selected LLM polish model.
		let replacedWithFull = false;
		let fullPcmBase64 = "";
		let cleanFull = "";
		const { daemon: curDaemon, action: curAction, insert: curInsert, composerActions: curComposer } = latestRef.current;

		if (rec.everHadSpeech && rec.fullChunks.length > 0 && rec.fullMs <= MAX_FULL_PASS_MS) {
			fullPcmBase64 = encodePcm16Base64(rec.fullChunks, rec.sampleRate, TARGET_SAMPLE_RATE);
			if (fullPcmBase64 !== "" && curDaemon.kind === "ready") {
				const fullResult = await curAction.run((ctx) =>
					curDaemon.held.plain.transcribe({ pcmBase64: fullPcmBase64, sampleRate: TARGET_SAMPLE_RATE }, ctx),
				);
				if (fullResult.kind === "done") {
					cleanFull = cleanTranscript(fullResult.value.text, false);
					if (cleanFull !== "") {
						for (let i = 0; i < insertedChunksRef.current; i += 1) {
							curComposer.undo();
						}
						curInsert(cleanFull);
						insertedChunksRef.current = 1;
						replacedWithFull = true;
					}
				}
			}
		} else if (rec.hasSpeech && rec.speechMs >= MIN_SPEECH_MS && rec.phraseChunks.length > 0) {
			enqueueTranscribe(rec.phraseChunks, rec.sampleRate, rec.speechMs < 1_000);
			await queueRef.current;
		}

		// Optional LLM audio/transcript polish pass (Gemini Flash Lite / Inkling Small / Inkling 2 Mini).
		const chosenPolish = polishModelRef.current;
		if (chosenPolish !== "off" && cleanFull !== "" && curDaemon.kind === "ready") {
			setState("polishing");
			publish("polishing", null, null);
			const polishResult = await curAction.run((ctx) =>
				curDaemon.held.plain.polish(
					{
						transcript: cleanFull,
						pcmBase64: fullPcmBase64 || undefined,
						sampleRate: fullPcmBase64 ? TARGET_SAMPLE_RATE : undefined,
						model: chosenPolish,
					},
					ctx,
				),
			);
			if (polishResult.kind === "done") {
				if (polishResult.value.polished && polishResult.value.text.trim() !== "") {
					const polishedText = polishResult.value.text.trim();
					if (polishedText !== cleanFull) {
						for (let i = 0; i < insertedChunksRef.current; i += 1) {
							curComposer.undo();
						}
						curInsert(polishedText);
						insertedChunksRef.current = 1;
					}
				} else if (polishResult.value.error) {
					setError(`Polish skipped: ${polishResult.value.error}`);
				}
			} else if (polishResult.kind === "failed") {
				setError(`Polish failed: ${polishResult.error}`);
			}
		}

		setState("idle");
		publish("idle", null, null);
		if (replacedWithFull || insertedChunksRef.current > 0) {
			focus();
		} else {
			setError((cur) => cur ?? t("noSpeech"));
		}
	}, [cleanupRecorder, enqueueTranscribe, focus, publish, t]);

	useEffect(() => {
		if (state !== "recording") return;
		elapsedRef.current = 0;
		const timer = window.setInterval(() => {
			elapsedRef.current += 1;
			publish("recording", () => void stopAndTranscribe(), cancelRecording);
		}, 1000);
		return () => window.clearInterval(timer);
	}, [state, publish, stopAndTranscribe, cancelRecording]);

	const startRecording = useCallback(async () => {
		setError(null);
		insertedChunksRef.current = 0;
		barsRef.current = [...EMPTY_BARS];
		elapsedRef.current = 0;
		if (!navigator.mediaDevices?.getUserMedia) {
			setError(t("micUnavailable"));
			return;
		}
		try {
			const stream = await acquireMicStream();
			const context = new AudioContext();
			const source = context.createMediaStreamSource(stream);
			const processor = context.createScriptProcessor(4096, 1, 1);
			const rec: RecorderSession = {
				stream,
				context,
				source,
				processor,
				sampleRate: context.sampleRate,
				preRoll: [],
				phraseChunks: [],
				fullChunks: [],
				fullMs: 0,
				everHadSpeech: false,
				hasSpeech: false,
				speechMs: 0,
				phraseMs: 0,
				silenceMs: 0,
				noiseFloor: 0.004,
				cancelled: false,
			};

			const onStop = () => void stopAndTranscribe();
			const onCancel = () => cancelRecording();

			processor.onaudioprocess = (event) => {
				if (rec.cancelled) return;
				const copy = new Float32Array(event.inputBuffer.getChannelData(0));
				const chunkMs = (copy.length / rec.sampleRate) * 1000;
				const rms = chunkRms(copy);
				const threshold = Math.max(0.015, rec.noiseFloor * 2.8);
				const isSpeech = rms >= threshold;

				// Push normalized bar height (log-boosted so normal speech fills the waveform cleanly).
				const level = Math.min(1, Math.sqrt(rms * 14));
				barsRef.current = [...barsRef.current.slice(1), { level, speech: isSpeech }];
				publish("recording", onStop, onCancel);

				if (rec.everHadSpeech && rec.fullMs <= MAX_FULL_PASS_MS) {
					rec.fullChunks.push(copy);
					rec.fullMs += chunkMs;
				}

				if (!rec.hasSpeech) {
					if (!isSpeech) {
						rec.noiseFloor = rec.noiseFloor * 0.92 + rms * 0.08;
						rec.preRoll.push(copy);
						if (rec.preRoll.length > PRE_ROLL_CHUNKS) rec.preRoll.shift();
						return;
					}
					// Speech just started: include pre-roll so the opening syllable isn't clipped.
					if (!rec.everHadSpeech) {
						rec.everHadSpeech = true;
						rec.fullChunks = [...rec.preRoll, copy];
						rec.fullMs = (rec.preRoll.length + 1) * chunkMs;
					}
					rec.hasSpeech = true;
					rec.phraseChunks = [...rec.preRoll, copy];
					rec.preRoll = [];
					rec.speechMs = chunkMs;
					rec.phraseMs = chunkMs;
					rec.silenceMs = 0;
					return;
				}

				rec.phraseChunks.push(copy);
				rec.phraseMs += chunkMs;
				if (isSpeech) {
					rec.speechMs += chunkMs;
					rec.silenceMs = 0;
				} else {
					rec.silenceMs += chunkMs;
				}

				if (rec.silenceMs >= PAUSE_FLUSH_MS || rec.phraseMs >= MAX_PHRASE_MS) {
					const toFlush = rec.phraseChunks;
					const spokenMs = rec.speechMs;
					rec.phraseChunks = [];
					rec.hasSpeech = false;
					rec.speechMs = 0;
					rec.phraseMs = 0;
					rec.silenceMs = 0;
					// Ignore tiny <350ms breath/click blips so Whisper doesn't hallucinate stray words.
					if (spokenMs >= MIN_SPEECH_MS) {
						enqueueTranscribe(toFlush, rec.sampleRate, spokenMs < 1_000);
					}
				}
			};

			source.connect(processor);
			processor.connect(context.destination);
			recorderRef.current = rec;
			setState("recording");
			publish("recording", onStop, onCancel);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("micUnavailable"));
		}
	}, [t, enqueueTranscribe, publish, stopAndTranscribe, cancelRecording]);

	const toggle = useCallback(() => {
		if (state === "recording") void stopAndTranscribe();
		else if (state === "idle") void startRecording();
	}, [state, startRecording, stopAndTranscribe]);

	useEffect(() => {
		if (state !== "recording") return;
		const onKey = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				cancelRecording();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [state, cancelRecording]);

	useCommand(DictateCommand, toggle);

	return (
		<span className={styles.wrap} data-voice-dictate="">
			{error !== null ? (
				<button className={styles.errorPill} onClick={() => setError(null)} type="button">
					{error}
				</button>
			) : null}
			{state === "recording" ? (
				<Tooltip.Root>
					<Tooltip.Trigger
						render={
							<IconButton
								aria-label={t("stopRecording")}
								className={styles.recordingBtn}
								data-voice-recording=""
								hierarchy="tertiary"
								onClick={() => void stopAndTranscribe()}
							>
								<StopCircleIcon />
							</IconButton>
						}
					/>
					<Tooltip.Portal>
						<Tooltip.Positioner>
							<Tooltip.Popup>{t("stopRecording")}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
			) : (
				<Tooltip.Root>
					<Tooltip.Trigger
						render={
							<IconButton
								aria-label={t("dictate")}
								data-voice-mic=""
								disabled={state === "transcribing" || state === "polishing"}
								hierarchy="tertiary"
								onClick={() => void startRecording()}
							>
								<MicSvg />
							</IconButton>
						}
					/>
					<Tooltip.Portal>
						<Tooltip.Positioner>
							<Tooltip.Popup>{t("dictate")}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
			)}
		</span>
	);
}

/** Strips basic Markdown punctuation so Kokoro reads assistant answers naturally. */
function cleanForSpeech(markdown: string): string {
	return markdown
		.replace(/```[\s\S]*?```/g, " (code block) ")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/^#{1,6}\s+/gm, "")
		.replace(/[*_~]+/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 15_000);
}

/** Keeps focus in the composer when pressing the Read Aloud button in an answer's foot. */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

/** Wraps the built-in `AnswerFoot` to add a subtle Read Aloud button next to Copy & Quote. */
function VoiceAnswerFoot(props: AnswerFootProps) {
	const { BuiltIn } = props;
	return (
		<BuiltIn
			{...props}
			quoteButton={
				<>
					{props.quoteButton}
					<SpeakAnswerButton markdown={props.answer.markdown} />
				</>
			}
		/>
	);
}

function SpeakAnswerButton({ markdown }: { readonly markdown: string }) {
	const { t } = useMessages(messages);
	const daemon = useHeld(VoiceDaemon, PARAMS, NO_READ);
	const action = useAction(daemon.kind === "ready" ? daemon.held : undefined);

	const onSpeak = () => {
		if (daemon.kind !== "ready") return;
		const text = cleanForSpeech(markdown);
		if (text === "") return;
		void action.run((ctx) => daemon.held.plain.speak({ text }, ctx));
	};

	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					<IconButton
						aria-label={t("readAloud")}
						data-voice-speak=""
						disabled={daemon.kind !== "ready" || action.pending}
						onClick={onSpeak}
						onMouseDown={keepFocus}
						onPointerDown={keepFocus}
					>
						<SpeakerSvg />
					</IconButton>
				}
			/>
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup>{t("readAloud")}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
