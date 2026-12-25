// The Voice plugin's shared contract: server remote object bridging the browser to local `voice` + LLM polish.

import { bool, int, method, obj, opt, PersonId, Server, str } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

/** Maximum base64 PCM payload accepted per dictation (~4 minutes at 16 kHz mono 16-bit PCM). */
export const MAX_PCM_BASE64 = 12_000_000;

/** Curated fast/cheap post-recording polish presets available on Kilo Gateway. */
export const POLISH_PRESETS = [
	{ id: "google/gemini-2.5-flash-lite", label: "Gemini Flash Lite (audio)", audio: true },
	{ id: "thinkingmachines/inkling-small", label: "Inkling Small (audio)", audio: true },
	{ id: "thinkingmachines/inkling-2-mini", label: "Inkling 2 Mini (text)", audio: false },
	{ id: "off", label: "Off (Whisper only)", audio: false },
] as const;

export type PolishPresetId = (typeof POLISH_PRESETS)[number]["id"];

/** Server remote object for local Whisper STT, Kokoro TTS, and optional LLM audio/transcript polish. */
export const VoiceDaemon = voicePlugin.remote("daemon", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: {},
	methods: {
		/** Transcribes base64-encoded 16-bit signed little-endian mono PCM audio via warm `voice serve`. */
		transcribe: method(
			obj({
				pcmBase64: str({ min: 1, max: MAX_PCM_BASE64 }),
				sampleRate: int(),
			}),
			obj({ text: str() }),
		),
		/** Polishes a dictated transcript (optionally with the recorded audio) via a configured Pi Roam model provider. */
		polish: method(
			obj({
				transcript: str({ min: 1, max: 32_000 }),
				pcmBase64: opt(str({ max: MAX_PCM_BASE64 })),
				sampleRate: opt(int()),
				model: opt(str({ max: 128 })),
			}),
			obj({
				text: str(),
				polished: bool(),
				modelUsed: opt(str()),
				error: opt(str()),
			}),
		),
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
