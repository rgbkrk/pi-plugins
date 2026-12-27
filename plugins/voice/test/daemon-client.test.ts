import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { disposeVoiceServe, pingServe, streamTranscribe } from "../daemon-client.ts";

describe("voice v0.6 warm serve client", () => {
	after(() => {
		disposeVoiceServe();
	});

	it("pings a persistent voice serve JSON-RPC 2.0 process", async () => {
		const pong = await pingServe();
		assert.equal(pong, "pong");
	});

	it("keeps Whisper warm across consecutive transcribe calls", async () => {
		const silence = new Int16Array(8_000);
		const t0 = performance.now();
		const first = await streamTranscribe(silence, 16_000);
		const coldMs = Math.round(performance.now() - t0);

		const t1 = performance.now();
		const second = await streamTranscribe(silence, 16_000);
		const warmMs = Math.round(performance.now() - t1);

		assert.equal(typeof first, "string");
		assert.equal(typeof second, "string");
		console.log(`voice serve transcribe: cold=${coldMs}ms, warm=${warmMs}ms`);
		assert.ok(warmMs < coldMs, `expected warm (${warmMs}ms) to be faster than cold (${coldMs}ms)`);
	});

	it("tears down cleanly on dispose and restarts on the next call", async () => {
		disposeVoiceServe();
		const pong = await pingServe();
		assert.equal(pong, "pong");
	});
});
