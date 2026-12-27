// The Voice plugin's web facet:
// 1. Composer dictation button (`slot: "controls"`, + ⌘K "Dictate (Voice)" command) with cached MediaStream reuse
//    (avoids repeated WKWebView permission prompts), pause-chunked live streaming via warm `voice serve`, and
//    server-buffered full-audio + LLM polish on Stop.
// 2. Minimal live scrolling waveform bar (`slot: "below"`) in the composer area while recording/polishing.
// 3. Dedicated `VoiceTranscriptMention` chip UI in the composer & sent messages (expands to `<transcript>` for agents).
// 4. Settings preference (`VoicePolishModel`) in Pi Roam Preferences so no extra controls clutter the recording bar.
// 5. Read-aloud button in `AnswerFoot` backed by `voice serve` Kokoro TTS.

import { Button, Chip, Composer, IconButton, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CloseIcon,
	type Command,
	Components,
	command,
	componentOf,
	createPortal,
	StopCircleIcon,
	useAction,
	useCommand,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type ChipProps, type LookProps, mentionType } from "@earendil-works/pi-roam/v1/web/mentions";
import {
	PreferenceChoice,
	type PreferenceControlProps,
	preferenceView,
	usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import {
	AnswerFoot,
	type AnswerFootProps,
	type ComposerButtonProps,
	composerPart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getRichComposer } from "../composer/bridge.ts";
import {
	formatTranscriptChipLabel,
	POLISH_PRESETS,
	VoiceDaemon,
	VoicePolishModel,
	VoiceTranscriptMention,
	type VoiceTranscriptSubject,
} from "./contract.ts";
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

type LiveVoiceSnapshot = {
	readonly sessionKey: string | null;
	readonly state: "idle" | "recording" | "transcribing" | "polishing";
	readonly elapsed: number;
	readonly inFlight: number;
	readonly bars: readonly WaveSample[];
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
	mentionType(self, VoiceTranscriptMention, {
		title: messages.message("transcriptTitle"),
		icon: MicSvg,
		chip: VoiceTranscriptChip,
		look: {
			shows: () => true,
			component: VoiceTranscriptLook,
		},
		describe: () => messages.message("transcriptDescribe"),
		dragText: (subject) => subject.text,
	});
	preferenceView(self, {
		preference: VoicePolishModel,
		title: messages.message("prefPolishTitle"),
		group: messages.message("prefGroup"),
		description: messages.message("prefPolishHint"),
		component: PolishModelPicker,
	});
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

/** Settings control for picking the post-recording polish model. */
function PolishModelPicker(named: PreferenceControlProps) {
	const [model, set] = usePreference(VoicePolishModel);
	return (
		<PreferenceChoice
			data={{ "data-preference-choice": VoicePolishModel.name }}
			onPick={set}
			options={POLISH_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
			value={model}
			{...named}
		/>
	);
}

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

/** Dedicated chip UI for dictated transcripts in the composer and sent messages. */
function VoiceTranscriptChip({ subject, WithTooltip }: ChipProps<VoiceTranscriptSubject>) {
	const label = formatTranscriptChipLabel(subject.text);
	const tooltip = subject.text.trim().slice(0, 480);
	return (
		<WithTooltip
			render={
				<Chip.Root
					data-chip-kind="mention"
					data-mention-type={VoiceTranscriptMention.name}
					data-voice-transcript-chip=""
					density="compact"
					semantic="neutral"
					variant="soft"
				/>
			}
			tooltip={tooltip}
		>
			<Chip.Icon>
				<MicSvg />
			</Chip.Icon>
			<Chip.Label>{label}</Chip.Label>
		</WithTooltip>
	);
}

/** Quick-look dialog when clicking a sent voice transcript chip in the chat. */
function VoiceTranscriptLook({ subject, ended }: LookProps<VoiceTranscriptSubject>) {
	const { t } = useMessages(messages);
	useEffect(() => {
		const onKey = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") ended("closed");
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [ended]);
	return createPortal(
		<div
			className={styles.lookBackdrop}
			data-voice-transcript-look=""
			onMouseDown={(event) => {
				event.stopPropagation();
				if (event.target === event.currentTarget) ended("closed");
			}}
			role="presentation"
		>
			<div aria-label={t("transcriptTitle")} className={styles.lookCard} role="dialog">
				<div className={styles.lookHeader}>
					<span className={styles.lookTitle}>
						<MicSvg />
						{t("transcriptTitle")}
					</span>
					<IconButton aria-label={t("close")} hierarchy="tertiary" onClick={() => ended("closed")}>
						<CloseIcon />
					</IconButton>
				</div>
				<p className={styles.lookText}>{subject.text}</p>
			</div>
		</div>,
		document.body,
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
/** Keep each streamed chunk <= 10s (~426 KB base64), safely under Chord's 1 MiB WebSocket frame cap. */
const MAX_PHRASE_MS = 10_000;
/** Rolling polish triggers at a sentence boundary once >=15s of unpolished speech has accumulated (or >=25s hard cap). */
const ROLLING_POLISH_SENTENCE_MS = 15_000;
const ROLLING_POLISH_MAX_MS = 25_000;
const PRE_ROLL_CHUNKS = 3;
const CAPTURE_BUFFER_SIZE = 4096;
const WORKLET_PROCESSOR_NAME = "pi-voice-pcm-capture";

const WORKLET_SOURCE = `
class PiVoicePcmCaptureProcessor extends AudioWorkletProcessor {
	constructor() {
		super();
		this._buffer = new Float32Array(${CAPTURE_BUFFER_SIZE});
		this._offset = 0;
	}
	process(inputs) {
		const input = inputs[0];
		const channel = input && input[0];
		if (!channel || channel.length === 0) return true;
		let read = 0;
		while (read < channel.length) {
			const space = this._buffer.length - this._offset;
			const take = Math.min(space, channel.length - read);
			this._buffer.set(channel.subarray(read, read + take), this._offset);
			this._offset += take;
			read += take;
			if (this._offset >= this._buffer.length) {
				const out = this._buffer;
				this.port.postMessage(out, [out.buffer]);
				this._buffer = new Float32Array(${CAPTURE_BUFFER_SIZE});
				this._offset = 0;
			}
		}
		return true;
	}
}
registerProcessor("${WORKLET_PROCESSOR_NAME}", PiVoicePcmCaptureProcessor);
`;

/**
 * Attaches mono PCM capture to `source` via `AudioWorkletNode` (inline Blob URL processor), automatically falling back
 * to `createScriptProcessor` if `audioWorklet` is unavailable or blocked (e.g. strict CSP on `blob:` URLs).
 */
async function attachAudioCapture(
	context: AudioContext,
	source: MediaStreamAudioSourceNode,
	onSamples: (samples: Float32Array) => void,
): Promise<() => void> {
	if (
		typeof AudioWorkletNode !== "undefined" &&
		context.audioWorklet &&
		typeof context.audioWorklet.addModule === "function"
	) {
		const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });
		const url = URL.createObjectURL(blob);
		try {
			await context.audioWorklet.addModule(url);
			const worklet = new AudioWorkletNode(context, WORKLET_PROCESSOR_NAME, {
				numberOfInputs: 1,
				numberOfOutputs: 1,
				channelCount: 1,
			});
			worklet.port.onmessage = (event: MessageEvent) => {
				if (event.data instanceof Float32Array) {
					onSamples(event.data);
				}
			};
			source.connect(worklet);
			worklet.connect(context.destination);
			return () => {
				worklet.port.onmessage = null;
				worklet.port.close();
				try {
					worklet.disconnect();
				} catch {
					// Ignore disconnect errors during teardown.
				}
			};
		} catch {
			// Fall back to ScriptProcessorNode if AudioWorklet is unavailable or rejected under CSP.
		} finally {
			URL.revokeObjectURL(url);
		}
	}

	const processor = context.createScriptProcessor(CAPTURE_BUFFER_SIZE, 1, 1);
	processor.onaudioprocess = (event) => {
		onSamples(new Float32Array(event.inputBuffer.getChannelData(0)));
	};
	source.connect(processor);
	processor.connect(context.destination);
	return () => {
		processor.onaudioprocess = null;
		try {
			processor.disconnect();
		} catch {
			// Ignore disconnect errors during teardown.
		}
	};
}

type RecorderSession = {
	readonly sessionId: string;
	readonly stream: MediaStream;
	readonly context: AudioContext;
	readonly source: MediaStreamAudioSourceNode;
	disconnectProcessor: () => void;
	readonly sampleRate: number;
	preRoll: Float32Array[];
	phraseChunks: Float32Array[];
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

/** Minimal live waveform strip rendered in the composer's `below` slot while recording or polishing. */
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

/** Serializes the composer's current value for simple change/empty detection (friendly to mid-polish Send/edits). */
function composerSnapshot(value: readonly unknown[]): string {
	return value
		.map((seg) => (typeof seg === "string" ? seg : `[chip:${String((seg as { id?: unknown }).id ?? "")}]`))
		.join("");
}

/** Reads the last 2 visible messages in this conversation to give the polish model accurate domain vocabulary. */
function readRecentConversationContext(anchor: Element | null): string | undefined {
	const root = anchor?.closest("[data-attach-drop]");
	if (!root) return undefined;
	const nodes = Array.from(root.querySelectorAll("[data-transcript-answer], [data-transcript-user]"));
	if (nodes.length === 0) return undefined;
	const recent = nodes.slice(-2);
	const parts: string[] = [];
	for (const node of recent) {
		const role = node.hasAttribute("data-transcript-answer") ? "Assistant" : "User";
		const text = (node.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 700);
		if (text !== "") parts.push(`${role}: ${text}`);
	}
	const combined = parts.join("\n").slice(0, 1_600);
	return combined || undefined;
}

/** Wraps editable dictated text in `<transcript>…</transcript>` so models recognize voice-dictated spans. */
function wrapDictated(text: string): string {
	const trimmed = text.trim();
	if (trimmed === "") return "";
	if (trimmed.startsWith("<transcript>") && trimmed.endsWith("</transcript>")) return trimmed;
	return `<transcript>${trimmed}</transcript>`;
}

/** Triggers a noticeable settle wobble + soft shimmer on the composer panel to show a polish pass landed. */
function wobbleComposerField(anchor: Element | null): void {
	const target = anchor?.closest("[data-composer-field]") ?? anchor?.closest("[data-composer]");
	if (!(target instanceof HTMLElement) || typeof target.animate !== "function") return;
	target.animate(
		[
			{ transform: "translateY(0) scale(1)", outline: "2px solid rgba(37, 99, 235, 0)", outlineOffset: "0px" },
			{ transform: "translateY(-2.5px) scale(1.008)", outline: "2px solid rgba(37, 99, 235, 0.45)", outlineOffset: "2px" },
			{ transform: "translateY(1.5px) scale(0.996)", outline: "2px solid rgba(37, 99, 235, 0.25)", outlineOffset: "1px" },
			{ transform: "translateY(0) scale(1)", outline: "2px solid rgba(37, 99, 235, 0)", outlineOffset: "0px" },
		],
		{ duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
	);
}

/** Safe wrapper around Elanor's `Composer.useActions()` so Voice works in both Elanor and Wordgard composers. */
function useOptionalElanorActions() {
	try {
		return Composer.useActions();
	} catch {
		return null;
	}
}

/** Composer mic button with live pause-chunked streaming + editable plain-text LLM polish on Stop. */
function DictateButton({ where, insert, focus }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const myKey = whereKey(where);
	const wrapRef = useRef<HTMLSpanElement>(null);
	const composerActions = useOptionalElanorActions();
	const daemon = useHeld(VoiceDaemon, PARAMS, NO_READ);
	const action = useAction(daemon.kind === "ready" ? daemon.held : undefined);
	const [polishModel] = usePreference(VoicePolishModel);

	const [state, setState] = useState<"idle" | "recording" | "transcribing" | "polishing">("idle");
	const [error, setError] = useState<string | null>(null);
	const recorderRef = useRef<RecorderSession | null>(null);
	const queueRef = useRef<Promise<void>>(Promise.resolve());
	const insertedChunksRef = useRef(0);
	const streamedTextsRef = useRef<string[]>([]);
	const unpolishedTextsRef = useRef<string[]>([]);
	const unpolishedMsRef = useRef(0);
	const inFlightRef = useRef(0);
	const barsRef = useRef<WaveSample[]>([...EMPTY_BARS]);
	const elapsedRef = useRef(0);

	const latestRef = useRef({ daemon, action, insert, composerActions, t, myKey, polishModel, where });
	latestRef.current = { daemon, action, insert, composerActions, t, myKey, polishModel, where };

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
				onStop,
				onCancel,
			});
		},
		[],
	);

	const enqueueTranscribe = useCallback(
		(sessionId: string, chunks: readonly Float32Array[], sampleRate: number, chunkDurationMs: number, shortChunk: boolean) => {
			const pcmBase64 = encodePcm16Base64(chunks, sampleRate, TARGET_SAMPLE_RATE);
			if (pcmBase64 === "") return;
			inFlightRef.current += 1;
			if (liveSnapshot.state !== "idle") publish(liveSnapshot.state);
			queueRef.current = queueRef.current.then(async () => {
				try {
					const {
						daemon: curDaemon,
						action: curAction,
						insert: curInsert,
						composerActions: curComposer,
						polishModel: chosenPolish,
						where: curWhere,
					} = latestRef.current;
					if (curDaemon.kind !== "ready") return;
					const result = await curAction.overlap((ctx) =>
						curDaemon.held.plain.transcribe({ pcmBase64, sampleRate: TARGET_SAMPLE_RATE, sessionId }, ctx),
					);
					if (result.kind === "failed") {
						setError(result.error);
						return;
					}
					const rich = getRichComposer(curWhere);
					const text = cleanTranscript(result.value.text, shortChunk);
					if (text !== "") {
						insertedChunksRef.current += 1;
						streamedTextsRef.current.push(text);
						unpolishedTextsRef.current.push(text);
						if (rich !== undefined) {
							rich.appendDictated(sessionId, text);
						} else {
							curInsert(text);
						}
					}
					unpolishedMsRef.current += chunkDurationMs;

					// Rolling sentence-boundary polish during long recordings so Stop only has to finish the last few seconds.
					const endsSentence = /[.!?]["')\]]?$/.test(text);
					const shouldCheckpoint =
						chosenPolish !== "off" &&
						unpolishedTextsRef.current.length > 0 &&
						((endsSentence && unpolishedMsRef.current >= ROLLING_POLISH_SENTENCE_MS) ||
							unpolishedMsRef.current >= ROLLING_POLISH_MAX_MS);

					if (shouldCheckpoint) {
						const beforeCheckpoint = curComposer ? composerSnapshot(curComposer.getValue()) : "";
						const fallbackSegment = unpolishedTextsRef.current.join(" ").trim();
						unpolishedTextsRef.current = [];
						unpolishedMsRef.current = 0;

						const recentContext = readRecentConversationContext(wrapRef.current);
						const cp = await curAction.overlap((ctx) =>
							curDaemon.held.plain.checkpoint(
								{
									sessionId,
									sampleRate: TARGET_SAMPLE_RATE,
									model: chosenPolish,
									fallbackSegment: fallbackSegment || undefined,
									recentContext,
								},
								ctx,
							),
						);
						if (cp.kind === "done" && cp.value.text.trim() !== "") {
							const curRich = getRichComposer(curWhere);
							if (curRich !== undefined) {
								if (curRich.hasSpan(sessionId)) {
									curRich.spliceDictated(sessionId, cp.value.text.trim(), { flash: cp.value.polished });
								}
							} else if (curComposer !== null) {
								const afterCheckpoint = composerSnapshot(curComposer.getValue());
								const untouched =
									afterCheckpoint === beforeCheckpoint &&
									!(insertedChunksRef.current > 0 && afterCheckpoint.trim() === "");
								if (untouched) {
									for (let i = 0; i < insertedChunksRef.current; i += 1) {
										curComposer.undo();
									}
									curInsert(wrapDictated(cp.value.text));
									insertedChunksRef.current = 1;
									if (cp.value.polished) wobbleComposerField(wrapRef.current);
								}
							}
						}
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
			rec.disconnectProcessor();
			rec.source.disconnect();
		} catch {
			// Ignore disconnect errors during teardown.
		}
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
		const rec = cleanupRecorder(true);
		setState("idle");
		publish("idle", null, null);
		if (rec !== null) {
			const { daemon: curDaemon, action: curAction } = latestRef.current;
			if (curDaemon.kind === "ready") {
				void curAction.overlap((ctx) => curDaemon.held.plain.discard({ sessionId: rec.sessionId }, ctx));
			}
		}
	}, [cleanupRecorder, publish]);

	const stopAndTranscribe = useCallback(async () => {
		const rec = cleanupRecorder(false);
		if (rec === null) {
			setState("idle");
			publish("idle", null, null);
			return;
		}
		const {
			daemon: curDaemon,
			action: curAction,
			insert: curInsert,
			composerActions: curComposer,
			polishModel: chosenPolish,
			where: curWhere,
		} = latestRef.current;
		const nextPhase = chosenPolish !== "off" ? "polishing" : "transcribing";
		setState(nextPhase);
		publish(nextPhase, null, null);

		await queueRef.current;

		const tailPcmBase64 =
			rec.hasSpeech && rec.phraseChunks.length > 0
				? encodePcm16Base64(rec.phraseChunks, rec.sampleRate, TARGET_SAMPLE_RATE)
				: undefined;
		const fallbackTranscript = streamedTextsRef.current.join(" ").trim();
		const richAtStop = getRichComposer(curWhere);
		const beforeFinish = curComposer ? composerSnapshot(curComposer.getValue()) : "";
		const alreadyCleared =
			richAtStop !== undefined
				? insertedChunksRef.current > 0 && richAtStop.isEmpty()
				: insertedChunksRef.current > 0 && beforeFinish.trim() === "";

		// If the user already cleared/sent the composer while recording, skip polish and stay out of their way.
		if (alreadyCleared) {
			if (curDaemon.kind === "ready") {
				void curAction.overlap((ctx) => curDaemon.held.plain.discard({ sessionId: rec.sessionId }, ctx));
			}
			richAtStop?.finishSpan(rec.sessionId);
			setState("idle");
			publish("idle", null, null);
			return;
		}

		let finalText = fallbackTranscript;
		let didPolish = false;
		const recentContext = readRecentConversationContext(wrapRef.current);
		if ((rec.everHadSpeech || tailPcmBase64) && curDaemon.kind === "ready") {
			const finishResult = await curAction.overlap((ctx) =>
				curDaemon.held.plain.finish(
					{
						sessionId: rec.sessionId,
						tailPcmBase64: tailPcmBase64 || undefined,
						sampleRate: TARGET_SAMPLE_RATE,
						model: chosenPolish,
						fallbackTranscript: fallbackTranscript || undefined,
						recentContext,
					},
					ctx,
				),
			);
			if (finishResult.kind === "done") {
				const cleaned = cleanTranscript(finishResult.value.text, false);
				if (cleaned !== "") finalText = cleaned;
				didPolish = finishResult.value.polished;
				if (!finishResult.value.polished && finishResult.value.error) {
					setError(`Polish skipped: ${finishResult.value.error}`);
				}
			} else if (finishResult.kind === "failed") {
				setError(`Polish failed: ${finishResult.error}`);
			}
		}

		const curRich = getRichComposer(curWhere);
		let userMovedOn = false;
		if (curRich !== undefined) {
			userMovedOn = insertedChunksRef.current > 0 && !curRich.hasSpan(rec.sessionId);
			if (finalText !== "" && !userMovedOn) {
				curRich.spliceDictated(rec.sessionId, finalText, { flash: didPolish });
				insertedChunksRef.current = 1;
			}
			curRich.finishSpan(rec.sessionId);
		} else if (curComposer !== null) {
			const afterFinish = composerSnapshot(curComposer.getValue());
			userMovedOn =
				(insertedChunksRef.current > 0 && afterFinish.trim() === "") || afterFinish !== beforeFinish;
			if (finalText !== "" && !userMovedOn) {
				for (let i = 0; i < insertedChunksRef.current; i += 1) {
					curComposer.undo();
				}
				curInsert(wrapDictated(finalText));
				insertedChunksRef.current = 1;
				if (didPolish) wobbleComposerField(wrapRef.current);
			}
		}

		setState("idle");
		publish("idle", null, null);
		if (!userMovedOn) {
			if (finalText !== "" || insertedChunksRef.current > 0) {
				focus();
			} else {
				setError((cur) => cur ?? t("noSpeech"));
			}
		}
	}, [cleanupRecorder, focus, publish, t]);

	useEffect(() => {
		if (state !== "recording") return;
		elapsedRef.current = 0;
		const timer = window.setInterval(() => {
			// If the user already hit Send while recording ("close enough"), stop cleanly without touching the composer.
			const curRich = getRichComposer(latestRef.current.where);
			const curComposer = latestRef.current.composerActions;
			const cleared =
				curRich !== undefined
					? curRich.isEmpty()
					: curComposer !== null && composerSnapshot(curComposer.getValue()).trim() === "";
			if (insertedChunksRef.current > 0 && cleared) {
				cancelRecording();
				return;
			}
			elapsedRef.current += 1;
			publish("recording", () => void stopAndTranscribe(), cancelRecording);
		}, 1000);
		return () => window.clearInterval(timer);
	}, [state, publish, stopAndTranscribe, cancelRecording]);

	const startRecording = useCallback(async () => {
		setError(null);
		insertedChunksRef.current = 0;
		streamedTextsRef.current = [];
		unpolishedTextsRef.current = [];
		unpolishedMsRef.current = 0;
		barsRef.current = [...EMPTY_BARS];
		elapsedRef.current = 0;
		if (!navigator.mediaDevices?.getUserMedia) {
			setError(t("micUnavailable"));
			return;
		}
		let stream: MediaStream | null = null;
		let context: AudioContext | null = null;
		try {
			stream = await acquireMicStream();
			context = new AudioContext();
			if (context.state === "suspended") {
				await context.resume();
			}
			const source = context.createMediaStreamSource(stream);
			const rec: RecorderSession = {
				sessionId: crypto.randomUUID(),
				stream,
				context,
				source,
				disconnectProcessor: () => {},
				sampleRate: context.sampleRate,
				preRoll: [],
				phraseChunks: [],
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

			const handleSamples = (copy: Float32Array) => {
				if (rec.cancelled) return;
				const chunkMs = (copy.length / rec.sampleRate) * 1000;
				const rms = chunkRms(copy);
				const threshold = Math.max(0.015, rec.noiseFloor * 2.8);
				const isSpeech = rms >= threshold;

				const level = Math.min(1, Math.sqrt(rms * 14));
				barsRef.current = [...barsRef.current.slice(1), { level, speech: isSpeech }];
				publish("recording", onStop, onCancel);

				if (!rec.hasSpeech) {
					if (!isSpeech) {
						rec.noiseFloor = rec.noiseFloor * 0.92 + rms * 0.08;
						rec.preRoll.push(copy);
						if (rec.preRoll.length > PRE_ROLL_CHUNKS) rec.preRoll.shift();
						return;
					}
					rec.everHadSpeech = true;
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
					const totalMs = rec.phraseMs;
					rec.phraseChunks = [];
					rec.hasSpeech = false;
					rec.speechMs = 0;
					rec.phraseMs = 0;
					rec.silenceMs = 0;
					if (spokenMs >= MIN_SPEECH_MS) {
						enqueueTranscribe(rec.sessionId, toFlush, rec.sampleRate, totalMs, spokenMs < 1_000);
					}
				}
			};

			rec.disconnectProcessor = await attachAudioCapture(context, source, handleSamples);
			recorderRef.current = rec;
			setState("recording");
			publish("recording", onStop, onCancel);
		} catch (err) {
			if (stream !== null) muteMicStream(stream);
			if (context !== null) void context.close().catch(() => {});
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
		<span className={styles.wrap} data-voice-dictate="" ref={wrapRef}>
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
