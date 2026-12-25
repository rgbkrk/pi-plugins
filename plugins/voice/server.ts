// The Voice plugin's server facet: serves `VoiceDaemon` to signed-in people (warm `voice serve` + LLM polish).

import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { VoiceDaemon } from "./contract.ts";
import { speakText, streamTranscribe } from "./daemon-client.ts";
import { createPolisher } from "./polish.ts";

const NOT_PERSON = deny("voice: only a signed-in person may use voice");

export default defineFacet((host) => {
	host.serve(
		VoiceDaemon,
		(_params, _principal, _admission, self) => {
			// Bind registries and interface helpers synchronously inside the factory (Chord requirement).
			const polish = createPolisher(self);
			return {
				transcribe: async ({ pcmBase64, sampleRate }) => {
					if (sampleRate < 8_000 || sampleRate > 96_000) {
						throw new Error("sampleRate must be between 8000 and 96000");
					}
					const raw = Buffer.from(pcmBase64, "base64");
					const sampleCount = Math.floor(raw.byteLength / 2);
					const pcm = new Int16Array(sampleCount);
					for (let i = 0; i < sampleCount; i += 1) {
						pcm[i] = raw.readInt16LE(i * 2);
					}
					const text = await streamTranscribe(pcm, sampleRate);
					return { text };
				},
				polish: async ({ transcript, pcmBase64, sampleRate, model }, ctx) =>
					polish({ transcript, pcmBase64, sampleRate, model }, ctx),
				speak: async ({ text, voice }) => {
					await speakText(text, voice);
					return { ok: true };
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : NOT_PERSON),
		},
	);
});
