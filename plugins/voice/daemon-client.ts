// Node.js client for `rgbkrk/voice` v0.6+:
// - Maintains a persistent `voice -q serve` JSON-RPC 2.0 child process (stdin/stdout) so Kokoro TTS (`speak`) and
//   local VAD (`listen`) stay warm in memory with zero cold start.
// - Transcribes browser/phone 16 kHz mono PCM via `voice -q transcribe <tmp.wav>`.

import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const REQUEST_TIMEOUT_MS = 90_000;

function voiceBin(): string {
	const cargoBin = path.join(os.homedir(), ".cargo", "bin", "voice");
	return existsSync(cargoBin) ? cargoBin : "voice";
}

type PendingCall = {
	readonly resolve: (value: unknown) => void;
	readonly reject: (err: Error) => void;
	readonly timer: NodeJS.Timeout;
};

/** Persistent `voice -q serve` JSON-RPC 2.0 client. */
class VoiceServeClient {
	private child: ChildProcessWithoutNullStreams | null = null;
	private rl: readline.Interface | null = null;
	private nextId = 1;
	private pending = new Map<number, PendingCall>();
	private readonly onProcessExit = (): void => {
		this.dispose();
	};

	private ensureStarted(): ChildProcessWithoutNullStreams {
		if (this.child !== null && !this.child.killed && this.child.exitCode === null) {
			return this.child;
		}
		if (this.rl !== null) {
			this.rl.close();
			this.rl = null;
		}
		const child = spawn(voiceBin(), ["-q", "serve"], { stdio: ["pipe", "pipe", "pipe"] });
		child.stderr.resume();
		this.child = child;
		process.off("exit", this.onProcessExit);
		process.once("exit", this.onProcessExit);

		const rl = readline.createInterface({ input: child.stdout });
		this.rl = rl;
		rl.on("line", (line) => {
			const trimmed = line.trim();
			if (trimmed === "") return;
			let msg: { id?: unknown; result?: unknown; error?: { message?: string } };
			try {
				msg = JSON.parse(trimmed) as { id?: unknown; result?: unknown; error?: { message?: string } };
			} catch {
				return;
			}
			if (typeof msg.id !== "number") return;
			const call = this.pending.get(msg.id);
			if (call === undefined) return;
			this.pending.delete(msg.id);
			clearTimeout(call.timer);
			if (msg.error !== undefined) {
				call.reject(new Error(msg.error.message ?? "voice serve error"));
			} else {
				call.resolve(msg.result);
			}
		});

		const failAll = (reason: string) => {
			if (this.rl === rl) this.rl = null;
			rl.close();
			if (this.child !== child) return;
			this.child = null;
			process.off("exit", this.onProcessExit);
			for (const [id, call] of this.pending) {
				clearTimeout(call.timer);
				call.reject(new Error(reason));
				this.pending.delete(id);
			}
		};

		child.on("error", (err) => failAll(`voice serve error: ${err.message}`));
		child.on("exit", (code) => failAll(`voice serve exited (code ${String(code)})`));
		return child;
	}

	call(method: string, params: Record<string, unknown> = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
		const child = this.ensureStarted();
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`voice serve timed out on ${method}`));
			}, timeoutMs);
			this.pending.set(id, { resolve, reject, timer });
			const payload = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
			child.stdin.write(payload, (err) => {
				if (err) {
					this.pending.delete(id);
					clearTimeout(timer);
					reject(err);
				}
			});
		});
	}

	dispose(): void {
		process.off("exit", this.onProcessExit);
		const rl = this.rl;
		this.rl = null;
		if (rl !== null) {
			rl.close();
		}
		const child = this.child;
		this.child = null;
		for (const [id, call] of this.pending) {
			clearTimeout(call.timer);
			call.reject(new Error("voice serve disposed"));
			this.pending.delete(id);
		}
		if (child !== null && !child.killed && child.exitCode === null) {
			child.kill();
		}
	}
}

const serveClient = new VoiceServeClient();

/** Builds a standard 16-bit signed little-endian mono RIFF/WAV buffer from `pcm` samples. */
export function encodeWav(pcm: Int16Array, sampleRate: number): Buffer {
	const dataSize = pcm.length * 2;
	const buf = Buffer.allocUnsafe(44 + dataSize);
	buf.write("RIFF", 0, 4, "ascii");
	buf.writeUInt32LE(36 + dataSize, 4);
	buf.write("WAVE", 8, 4, "ascii");
	buf.write("fmt ", 12, 4, "ascii");
	buf.writeUInt32LE(16, 16);
	buf.writeUInt16LE(1, 20); // PCM
	buf.writeUInt16LE(1, 22); // mono
	buf.writeUInt32LE(sampleRate, 24);
	buf.writeUInt32LE(sampleRate * 2, 28);
	buf.writeUInt16LE(2, 32);
	buf.writeUInt16LE(16, 34);
	buf.write("data", 36, 4, "ascii");
	buf.writeUInt32LE(dataSize, 40);
	for (let i = 0; i < pcm.length; i += 1) {
		buf.writeInt16LE(pcm[i]!, 44 + i * 2);
	}
	return buf;
}

/**
 * Transcribes 16-bit signed little-endian mono PCM audio using the warm `voice serve` JSON-RPC `"transcribe"` method
 * (keeping Whisper loaded in memory for fast streaming chunks), falling back to `voice -q transcribe <wav>` if an
 * older `voice` binary doesn't implement `"transcribe"` yet.
 */
export async function streamTranscribe(pcm: Int16Array, sampleRate: number): Promise<string> {
	if (pcm.length === 0) return "";
	const tmpWav = path.join(os.tmpdir(), `pi-voice-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
	await writeFile(tmpWav, encodeWav(pcm, sampleRate));
	try {
		try {
			const result = (await serveClient.call("transcribe", { path: tmpWav })) as { text?: string } | undefined;
			return typeof result?.text === "string" ? result.text.trim() : "";
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (!msg.includes("Unknown method") && !msg.includes("Method not found")) throw err;
			const { stdout } = await execFileAsync(voiceBin(), ["-q", "transcribe", tmpWav], {
				timeout: REQUEST_TIMEOUT_MS,
			});
			return stdout.trim();
		}
	} finally {
		await unlink(tmpWav).catch(() => {});
	}
}

/** Sends text to the warm `voice serve` Kokoro TTS process. */
export async function speakText(text: string, voice?: string): Promise<void> {
	await serveClient.call("speak", { text, ...(voice ? { voice } : {}) });
}

/** Pings the warm `voice serve` process (used in tests). */
export async function pingServe(): Promise<unknown> {
	return serveClient.call("ping", {}, 15_000);
}

/** Stops the persistent `voice serve` child process. */
export function disposeVoiceServe(): void {
	serveClient.dispose();
}
