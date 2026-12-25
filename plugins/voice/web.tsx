// The Voice plugin's web facet:
// 1. Composer dictation button (+ ⌘K "Dictate (Voice)" command): records browser mic audio as 16 kHz mono PCM,
//    sends it to the server's `VoiceDaemon` (backed by local `voiced` Whisper STT), and inserts the transcript at the
//    caret in the session composer.
// 2. Read-aloud button in `AnswerFoot`: sends any finished assistant answer to `voiced` Kokoro TTS.

import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	Components,
	command,
	componentOf,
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
import { useCallback, useEffect, useRef, useState } from "react";
import { VoiceDaemon } from "./contract.ts";
import { messages } from "./messages.ts";
import { voicePlugin } from "./plugin.ts";
import styles from "./voice.module.css";

const NO_READ = [] as const;
const PARAMS = {} as const;
const TARGET_SAMPLE_RATE = 16_000;

const DictateCommand: Command = {
	id: voicePlugin.id("dictate"),
	title: messages.message("dictate"),
};

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, DictateCommand);
	composerPart(self, {
		slot: "controls",
		part: voicePlugin.id("dictate"),
		component: DictateButton,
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

/** Crisp 18px speaker SVG for Read Aloud. */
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

type RecorderSession = {
	readonly stream: MediaStream;
	readonly context: AudioContext;
	readonly source: MediaStreamAudioSourceNode;
	readonly processor: ScriptProcessorNode;
	readonly chunks: Float32Array[];
	readonly sampleRate: number;
};

/** Composer mic button that records audio, sends it to `VoiceDaemon.transcribe`, and inserts the transcript. */
function DictateButton({ insert, focus }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const daemon = useHeld(VoiceDaemon, PARAMS, NO_READ);
	const action = useAction(daemon.kind === "ready" ? daemon.held : undefined);

	const [state, setState] = useState<"idle" | "recording" | "transcribing">("idle");
	const [elapsed, setElapsed] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const recorderRef = useRef<RecorderSession | null>(null);

	const cleanupRecorder = useCallback((): RecorderSession | null => {
		const rec = recorderRef.current;
		recorderRef.current = null;
		if (rec === null) return null;
		try {
			rec.processor.disconnect();
			rec.source.disconnect();
		} catch {
			// Ignore disconnect errors during teardown.
		}
		for (const track of rec.stream.getTracks()) track.stop();
		void rec.context.close().catch(() => {});
		return rec;
	}, []);

	useEffect(() => {
		return () => {
			cleanupRecorder();
		};
	}, [cleanupRecorder]);

	useEffect(() => {
		if (state !== "recording") return;
		setElapsed(0);
		const timer = window.setInterval(() => setElapsed((n) => n + 1), 1000);
		return () => window.clearInterval(timer);
	}, [state]);

	const startRecording = useCallback(async () => {
		setError(null);
		if (!navigator.mediaDevices?.getUserMedia) {
			setError(t("micUnavailable"));
			return;
		}
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
			});
			const context = new AudioContext();
			const source = context.createMediaStreamSource(stream);
			const processor = context.createScriptProcessor(4096, 1, 1);
			const chunks: Float32Array[] = [];
			processor.onaudioprocess = (event) => {
				const input = event.inputBuffer.getChannelData(0);
				chunks.push(new Float32Array(input));
			};
			source.connect(processor);
			processor.connect(context.destination);
			recorderRef.current = { stream, context, source, processor, chunks, sampleRate: context.sampleRate };
			setState("recording");
		} catch (err) {
			setError(err instanceof Error ? err.message : t("micUnavailable"));
		}
	}, [t]);

	const stopAndTranscribe = useCallback(async () => {
		const rec = cleanupRecorder();
		if (rec === null) {
			setState("idle");
			return;
		}
		const pcmBase64 = encodePcm16Base64(rec.chunks, rec.sampleRate, TARGET_SAMPLE_RATE);
		if (pcmBase64 === "") {
			setState("idle");
			setError(t("noSpeech"));
			return;
		}
		if (daemon.kind !== "ready") {
			setState("idle");
			setError("Voice service is not ready yet.");
			return;
		}
		setState("transcribing");
		const result = await action.run((ctx) =>
			daemon.held.plain.transcribe({ pcmBase64, sampleRate: TARGET_SAMPLE_RATE }, ctx),
		);
		setState("idle");
		if (result.kind === "failed") {
			setError(result.error);
			return;
		}
		const text = result.value.text.trim();
		if (text === "") {
			setError(t("noSpeech"));
			return;
		}
		insert(text);
		focus();
	}, [cleanupRecorder, daemon, action, insert, focus, t]);

	const toggle = useCallback(() => {
		if (state === "recording") void stopAndTranscribe();
		else if (state === "idle") void startRecording();
	}, [state, startRecording, stopAndTranscribe]);

	// Escape cancels an active recording without transcribing.
	useEffect(() => {
		if (state !== "recording") return;
		const onKey = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				cleanupRecorder();
				setState("idle");
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [state, cleanupRecorder]);

	useCommand(DictateCommand, toggle);

	return (
		<span className={styles.wrap} data-voice-dictate="">
			{error !== null ? (
				<button className={styles.errorPill} onClick={() => setError(null)} type="button">
					{error}
				</button>
			) : null}
			{state === "recording" ? (
				<button
					aria-label={t("stopRecording")}
					className={styles.recording}
					data-voice-recording=""
					onClick={() => void stopAndTranscribe()}
					type="button"
				>
					<span className={styles.pulse} />
					{formatElapsed(elapsed)}
				</button>
			) : state === "transcribing" ? (
				<span className={styles.transcribing} data-voice-transcribing="">
					{t("transcribing")}
				</span>
			) : (
				<Tooltip.Root>
					<Tooltip.Trigger
						render={
							<IconButton
								aria-label={t("dictate")}
								data-voice-mic=""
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
