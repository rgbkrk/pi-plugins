import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { disposeVoiceServe, pingServe, streamTranscribe } from "../daemon-client.ts";

describe("voice v0.6 client", () => {
	after(() => {
		disposeVoiceServe();
	});

	it("pings a persistent voice serve JSON-RPC 2.0 process", async () => {
		const pong = await pingServe();
		assert.equal(pong, "pong");
	});

	it("transcribes 16 kHz mono PCM via voice transcribe", async () => {
		const silence = new Int16Array(8_000);
		const text = await streamTranscribe(silence, 16_000);
		assert.equal(typeof text, "string");
	});
});
