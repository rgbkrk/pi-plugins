// The Voice plugin's server facet: serves `VoiceDaemon` to signed-in people (warm `voice serve` + server-buffered
// full-audio pass + LLM polish).

import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { VoiceDaemon, VoicePolishModel } from "./contract.ts";
import { speakText, streamTranscribe } from "./daemon-client.ts";
import { createPolisher } from "./polish.ts";

const NOT_PERSON = deny("voice: only a signed-in person may use voice");

/** Max buffered PCM per recording (~5 minutes at 16 kHz mono 16-bit PCM = 9.6 MB). */
const MAX_SESSION_BYTES = 10 * 1024 * 1024;
const SESSION_TTL_MS = 10 * 60 * 1000;

type BufferedRecording = {
	readonly chunks: Buffer[];
	totalBytes: number;
	readonly sampleRate: number;
	updatedAt: number;
};

const recordings = new Map<string, BufferedRecording>();

function pruneRecordings(): void {
	const cutoff = Date.now() - SESSION_TTL_MS;
	for (const [id, rec] of recordings) {
		if (rec.updatedAt < cutoff) recordings.delete(id);
	}
}

function appendChunk(sessionId: string, raw: Buffer, sampleRate: number): void {
	pruneRecordings();
	let rec = recordings.get(sessionId);
	if (rec === undefined) {
		rec = { chunks: [], totalBytes: 0, sampleRate, updatedAt: Date.now() };
		recordings.set(sessionId, rec);
	}
	if (rec.totalBytes + raw.byteLength <= MAX_SESSION_BYTES) {
		rec.chunks.push(raw);
		rec.totalBytes += raw.byteLength;
	}
	rec.updatedAt = Date.now();
}

function bufferToInt16(raw: Buffer): Int16Array {
	const sampleCount = Math.floor(raw.byteLength / 2);
	const pcm = new Int16Array(sampleCount);
	for (let i = 0; i < sampleCount; i += 1) {
		pcm[i] = raw.readInt16LE(i * 2);
	}
	return pcm;
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [VoicePolishModel]);
	host.serve(
		VoiceDaemon,
		(_params, _principal, _admission, self) => {
			// Bind registries and interface helpers synchronously inside the factory (Chord requirement).
			const polish = createPolisher(self);
			return {
				transcribe: async ({ pcmBase64, sampleRate, sessionId }) => {
					if (sampleRate < 8_000 || sampleRate > 96_000) {
						throw new Error("sampleRate must be between 8000 and 96000");
					}
					const raw = Buffer.from(pcmBase64, "base64");
					if (sessionId) appendChunk(sessionId, raw, sampleRate);
					const text = await streamTranscribe(bufferToInt16(raw), sampleRate);
					return { text };
				},
				finish: async ({ sessionId, tailPcmBase64, sampleRate, model, fallbackTranscript, recentContext }, ctx) => {
					if (sampleRate < 8_000 || sampleRate > 96_000) {
						throw new Error("sampleRate must be between 8000 and 96000");
					}
					if (tailPcmBase64) {
						appendChunk(sessionId, Buffer.from(tailPcmBase64, "base64"), sampleRate);
					}
					const rec = recordings.get(sessionId);
					recordings.delete(sessionId);

					const merged = rec && rec.chunks.length > 0 ? Buffer.concat(rec.chunks) : Buffer.alloc(0);
					const fullPcm = merged.byteLength >= 2 ? bufferToInt16(merged) : undefined;

					let transcript = (fallbackTranscript ?? "").trim();
					if (fullPcm !== undefined && fullPcm.length > 0) {
						try {
							const fullWhisper = (await streamTranscribe(fullPcm, rec?.sampleRate ?? sampleRate)).trim();
							if (fullWhisper !== "") transcript = fullWhisper;
						} catch {
							// Keep fallbackTranscript if full Whisper pass fails.
						}
					}

					if (transcript === "") {
						return { text: "", polished: false };
					}

					return polish(
						{
							transcript,
							pcm: fullPcm,
							sampleRate: rec?.sampleRate ?? sampleRate,
							model,
							recentContext,
						},
						ctx,
					);
				},
				discard: async ({ sessionId }) => {
					recordings.delete(sessionId);
					return { ok: true };
				},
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
