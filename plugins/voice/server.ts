// The Voice plugin's server facet: serves `VoiceDaemon` to signed-in people (warm `voice serve` + server-buffered
// rolling sentence-boundary polish + final tail polish).

import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { VoiceDaemon, VoicePolishModel } from "./contract.ts";
import { speakText, streamTranscribe } from "./daemon-client.ts";
import { createPolisher } from "./polish.ts";

const NOT_PERSON = deny("voice: only a signed-in person may use voice");

/** Max buffered unpolished PCM per recording (~5 minutes at 16 kHz mono 16-bit PCM = 9.6 MB). */
const MAX_SESSION_BYTES = 10 * 1024 * 1024;
const SESSION_TTL_MS = 10 * 60 * 1000;

type BufferedRecording = {
	/** PCM chunks accumulated since the last rolling polish checkpoint. */
	unpolishedChunks: Buffer[];
	totalBytes: number;
	/** Already-polished earlier segments of this recording, in order. */
	readonly polishedSegments: string[];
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
		rec = { unpolishedChunks: [], totalBytes: 0, polishedSegments: [], sampleRate, updatedAt: Date.now() };
		recordings.set(sessionId, rec);
	}
	if (rec.totalBytes + raw.byteLength <= MAX_SESSION_BYTES) {
		rec.unpolishedChunks.push(raw);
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

/** Combines recent conversation context with the tail of already-polished segments for continuity. */
function combinedContext(recentContext: string | undefined, polishedSegments: readonly string[]): string | undefined {
	const parts: string[] = [];
	if (recentContext?.trim()) parts.push(recentContext.trim());
	if (polishedSegments.length > 0) {
		const prior = polishedSegments.join(" ").slice(-400);
		parts.push(`Earlier in this same dictated message: ${prior}`);
	}
	const out = parts.join("\n").slice(0, 1_900);
	return out || undefined;
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [VoicePolishModel]);
	host.serve(
		VoiceDaemon,
		(_params, _principal, _admission, objSelf) => {
			// Bind registries and interface helpers synchronously inside the factory (Chord requirement).
			const polish = createPolisher(objSelf);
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
				checkpoint: async ({ sessionId, sampleRate, model, fallbackSegment, recentContext }, ctx) => {
					const rec = recordings.get(sessionId);
					if (rec === undefined || rec.unpolishedChunks.length === 0) {
						return { text: rec ? rec.polishedSegments.join(" ") : "", polished: false };
					}
					// Drain only the unpolished chunks so any audio arriving later starts a fresh segment.
					const drained = rec.unpolishedChunks;
					rec.unpolishedChunks = [];
					rec.updatedAt = Date.now();

					const merged = Buffer.concat(drained);
					const segPcm = merged.byteLength >= 2 ? bufferToInt16(merged) : undefined;

					let segText = (fallbackSegment ?? "").trim();
					if (segPcm !== undefined && segPcm.length > 0) {
						try {
							const fullWhisper = (await streamTranscribe(segPcm, rec.sampleRate ?? sampleRate)).trim();
							if (fullWhisper !== "") segText = fullWhisper;
						} catch {
							// Keep fallbackSegment if Whisper pass fails.
						}
					}

					if (segText === "") {
						return { text: rec.polishedSegments.join(" "), polished: false };
					}

					const res = await polish(
						{
							transcript: segText,
							pcm: segPcm,
							sampleRate: rec.sampleRate ?? sampleRate,
							model,
							recentContext: combinedContext(recentContext, rec.polishedSegments),
						},
						ctx,
					);
					const finalSeg = res.text.trim() || segText;
					rec.polishedSegments.push(finalSeg);
					return {
						text: rec.polishedSegments.join(" "),
						polished: res.polished,
						error: res.error,
					};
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

					const priorSegments = rec?.polishedSegments ?? [];
					const merged =
						rec && rec.unpolishedChunks.length > 0 ? Buffer.concat(rec.unpolishedChunks) : Buffer.alloc(0);
					const tailPcm = merged.byteLength >= 2 ? bufferToInt16(merged) : undefined;

					// If nothing remains unpolished after rolling checkpoints, return the already-polished text immediately!
					if (tailPcm === undefined || tailPcm.length === 0) {
						const done = priorSegments.join(" ").trim() || (fallbackTranscript ?? "").trim();
						return { text: done, polished: priorSegments.length > 0 };
					}

					let tailText = priorSegments.length === 0 ? (fallbackTranscript ?? "").trim() : "";
					try {
						const fullWhisper = (await streamTranscribe(tailPcm, rec?.sampleRate ?? sampleRate)).trim();
						if (fullWhisper !== "") tailText = fullWhisper;
					} catch {
						// Keep fallback if Whisper pass fails.
					}

					if (tailText === "") {
						const done = priorSegments.join(" ").trim() || (fallbackTranscript ?? "").trim();
						return { text: done, polished: priorSegments.length > 0 };
					}

					const res = await polish(
						{
							transcript: tailText,
							pcm: tailPcm,
							sampleRate: rec?.sampleRate ?? sampleRate,
							model,
							recentContext: combinedContext(recentContext, priorSegments),
						},
						ctx,
					);
					const finalTail = res.text.trim() || tailText;
					const combined = [...priorSegments, finalTail].join(" ").trim();
					return {
						text: combined,
						polished: res.polished || priorSegments.length > 0,
						modelUsed: res.modelUsed,
						error: res.error,
					};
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
