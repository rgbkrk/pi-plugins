// The Voice plugin's shared contract: server remote object, polish preference, and voice transcript mention chip.

import { bool, int, method, obj, oneOf, opt, PersonId, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { voicePlugin } from "./plugin.ts";

/** Maximum base64 PCM chunk accepted per RPC call (kept safely under Chord's 1 MiB WebSocket frame cap). */
export const MAX_CHUNK_BASE64 = 750_000;

/** Curated fast/cheap post-recording polish presets available on Kilo Gateway. */
export const POLISH_PRESETS = [
	{ id: "google/gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite (audio)", audio: true },
	{ id: "thinkingmachines/inkling-small", label: "Inkling Small (audio)", audio: true },
	{ id: "thinkingmachines/inkling-2-mini", label: "Inkling 2 Mini (text)", audio: false },
	{ id: "off", label: "Off (Whisper only)", audio: false },
] as const;

export type PolishPresetId = (typeof POLISH_PRESETS)[number]["id"];

/** User preference in Pi Roam Settings for which model polishes dictation on Stop. */
export const VoicePolishModel = voicePlugin.preference<PolishPresetId>("polish-model", {
	version: 1,
	schema: oneOf(
		"google/gemini-2.5-flash-lite",
		"thinkingmachines/inkling-small",
		"thinkingmachines/inkling-2-mini",
		"off",
	),
	default: "google/gemini-2.5-flash-lite",
});

/** Subject carried by a voice transcript chip in the composer and sent messages. */
export const VoiceTranscriptSubject = obj({
	text: str({ min: 1, max: 32_000 }),
});
export type VoiceTranscriptSubject = Static<typeof VoiceTranscriptSubject>;

/** Mention type giving dictated transcripts their own dedicated chip UI and `<transcript>` agent expansion. */
export const VoiceTranscriptMention = defineMentionType(voicePlugin.id("transcript"), VoiceTranscriptSubject);

/** Concise one-line label for a voice transcript chip. */
export function formatTranscriptChipLabel(text: string): string {
	const single = text.replace(/\s+/g, " ").trim();
	if (single.length <= 56) return single;
	return `${single.slice(0, 55)}…`;
}

/** Server remote object for local Whisper STT, Kokoro TTS, and server-buffered 2-pass LLM polish. */
export const VoiceDaemon = voicePlugin.remote("daemon", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: {},
	methods: {
		/**
		 * Transcribes one 16-bit signed little-endian mono PCM chunk via warm `voice serve`.
		 * When `sessionId` is supplied, also appends the raw PCM chunk to the server-side recording buffer for
		 * full-audio re-transcription & polish on `finish` (avoiding >1 MiB WebSocket frames).
		 */
		transcribe: method(
			obj({
				pcmBase64: str({ min: 1, max: MAX_CHUNK_BASE64 }),
				sampleRate: int(),
				sessionId: opt(str({ max: 64 })),
			}),
			obj({ text: str() }),
		),
		/**
		 * Rolling checkpoint during a long recording: polishes the unpolished PCM chunks accumulated since the last
		 * checkpoint (at a sentence boundary), caches the polished segment on the server, and returns the combined
		 * polished text so far.
		 */
		checkpoint: method(
			obj({
				sessionId: str({ min: 1, max: 64 }),
				sampleRate: int(),
				model: opt(str({ max: 128 })),
				fallbackSegment: opt(str({ max: 16_000 })),
				recentContext: opt(str({ max: 2_000 })),
			}),
			obj({
				text: str(),
				polished: bool(),
				error: opt(str()),
			}),
		),
		/**
		 * Finishes a buffered recording session: appends any final tail chunk, polishes only the remaining unpolished
		 * audio since the last checkpoint, and returns the full combined transcript.
		 */
		finish: method(
			obj({
				sessionId: str({ min: 1, max: 64 }),
				tailPcmBase64: opt(str({ max: MAX_CHUNK_BASE64 })),
				sampleRate: int(),
				model: opt(str({ max: 128 })),
				fallbackTranscript: opt(str({ max: 32_000 })),
				recentContext: opt(str({ max: 2_000 })),
			}),
			obj({
				text: str(),
				polished: bool(),
				modelUsed: opt(str()),
				error: opt(str()),
			}),
		),
		/** Discards a cancelled server-side recording buffer. */
		discard: method(obj({ sessionId: str({ min: 1, max: 64 }) }), obj({ ok: bool() })),
		/** Speaks text aloud via warm `voice serve` Kokoro TTS. */
		speak: method(
			obj({
				text: str({ min: 1, max: 16_000 }),
				voice: opt(str({ max: 64 })),
			}),
			obj({ ok: bool() }),
		),
	},
});
