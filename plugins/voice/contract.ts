// The Voice plugin's shared contract: server remote object bridging the browser to the local voiced daemon.

import { bool, int, method, obj, opt, PersonId, Server, str } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

/** Maximum base64 PCM payload accepted per dictation (~4 minutes at 16 kHz mono 16-bit PCM). */
export const MAX_PCM_BASE64 = 12_000_000;

/** Server remote object for local Whisper STT and Kokoro TTS via `~/.voice/daemon.sock`. */
export const VoiceDaemon = voicePlugin.remote("daemon", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: {},
	methods: {
		/** Transcribes base64-encoded 16-bit signed little-endian mono PCM audio via voiced Whisper STT. */
		transcribe: method(
			obj({
				pcmBase64: str({ min: 1, max: MAX_PCM_BASE64 }),
				sampleRate: int(),
			}),
			obj({ text: str() }),
		),
		/** Speaks text aloud via voiced Kokoro TTS. */
		speak: method(
			obj({
				text: str({ min: 1, max: 16_000 }),
				voice: opt(str({ max: 64 })),
			}),
			obj({ ok: bool() }),
		),
	},
});
