// The Voice plugin's shared contract: server remote object bridging the browser to local `voice` + LLM polish.

import { bool, int, method, obj, opt, PersonId, Server, str } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

/** Maximum base64 PCM chunk accepted per RPC call (kept safely under Chord's 1 MiB WebSocket frame cap). */
export const MAX_CHUNK_BASE64 = 750_000;

/** Curated fast/cheap post-recording polish presets available on Kilo Gateway. */
export const POLISH_PRESETS = [
	{ id: "google/gemini-2.5-flash-lite", label: "Gemini Flash Lite (audio)", audio: true },
	{ id: "thinkingmachines/inkling-small", label: "Inkling Small (audio)", audio: true },
	{ id: "thinkingmachines/inkling-2-mini", label: "Inkling 2 Mini (text)", audio: false },
	{ id: "off", label: "Off (Whisper only)", audio: false },
] as const;

export type PolishPresetId = (typeof POLISH_PRESETS)[number]["id"];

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
		 * Finishes a buffered recording session: appends any final tail chunk, runs a single full-audio Whisper pass
		 * over the concatenated PCM, and optionally runs the selected LLM audio+transcript polish model.
		 */
		finish: method(
			obj({
				sessionId: str({ min: 1, max: 64 }),
				tailPcmBase64: opt(str({ max: MAX_CHUNK_BASE64 })),
				sampleRate: int(),
				model: opt(str({ max: 128 })),
				fallbackTranscript: opt(str({ max: 32_000 })),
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
