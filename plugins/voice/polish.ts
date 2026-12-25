// Server-side LLM polish pass for dictated transcripts (with optional audio attachment).
// Resolves the requested model from any ModelProvider configured on this Pi (e.g. Kilo Gateway) via Pi Roam's
// `SessionModels` + `ModelProvider.authorize` — zero hardcoded API keys.

import {
	type Context,
	type ObjectSelf,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { ModelId, ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { ServerRuntime, thingAs } from "@earendil-works/pi-roam/v1/server";
import { POLISH_PRESETS } from "./contract.ts";
import { encodeWav } from "./daemon-client.ts";

const SYSTEM_PROMPT = [
	"You clean up voice-dictated messages for a software engineer.",
	"Use the attached audio (when provided) together with the rough Whisper transcript to produce the exact intended message.",
	"Fix misheard technical terms, repository/tool names, punctuation, and verbal false starts while preserving the speaker's exact meaning, tone, and wording.",
	"Do not summarize, do not answer the message, and do not add commentary.",
	"Output ONLY the cleaned message text.",
].join(" ");

const DEFAULT_MODEL = POLISH_PRESETS[0].id;

type AuthEndpoint = {
	readonly apiKey?: string | undefined;
	readonly baseUrl?: string | undefined;
	readonly headers?: Readonly<Record<string, string | null>> | undefined;
};

/** Finds a configured `ModelProvider` offering `modelId` and returns its live `RequestAuth`. */
async function authorizeForModel(
	self: ObjectSelf<PiRoamPrincipal>,
	modelId: string,
	lifetime: Context,
): Promise<AuthEndpoint | undefined> {
	const runtime = self.registry(ServerRuntime);
	const asProvider = thingAs(self, ModelProvider);
	return runtime.value.host.root(async (serverCtx) => {
		const list = await serverCtx.get(SessionModels, { workspace: PI_WORKSPACE });
		await until(list.complete, (complete) => complete, serverCtx);
		for (const providerId of list.providers.value) {
			try {
				const ref = await asProvider({ workspace: PI_WORKSPACE, thing: providerId }, serverCtx);
				const watch = await ref.models.watch(serverCtx);
				const hasModel = watch.value.rows.some((row) => row.model === modelId);
				await watch.stop();
				if (!hasModel) continue;
				const authorized = await ref.authorize({ model: modelId as ModelId }, serverCtx);
				if (authorized.auth.baseUrl || authorized.auth.apiKey) {
					return authorized.auth;
				}
			} catch {
				// Try next provider.
			}
		}
		return undefined;
	}, lifetime);
}

/** Sends a chat/completions request to an OpenAI-compatible endpoint (optionally with WAV `input_audio`). */
async function callChatCompletion(
	auth: AuthEndpoint,
	model: string,
	transcript: string,
	wavBase64: string | undefined,
): Promise<string> {
	const base = (auth.baseUrl ?? "").replace(/\/+$/, "");
	if (base === "") throw new Error("Provider has no baseUrl");
	const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;

	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (auth.headers) {
		for (const [k, v] of Object.entries(auth.headers)) {
			if (v !== null) headers[k] = v;
		}
	}
	if (auth.apiKey && !headers.Authorization && !headers.authorization) {
		headers.Authorization = `Bearer ${auth.apiKey}`;
	}

	const userContent =
		wavBase64 !== undefined
			? [
					{
						type: "text",
						text: `Rough Whisper transcript:\n${transcript}\n\nReturn ONLY the cleaned message text:`,
					},
					{
						type: "input_audio",
						input_audio: { data: wavBase64, format: "wav" },
					},
				]
			: `Rough Whisper transcript:\n${transcript}\n\nReturn ONLY the cleaned message text:`;

	const res = await fetch(url, {
		method: "POST",
		headers,
		body: JSON.stringify({
			model,
			temperature: 0.1,
			messages: [
				{ role: "system", content: SYSTEM_PROMPT },
				{ role: "user", content: userContent },
			],
		}),
	});
	if (!res.ok) {
		const body = await res.text().catch(() => "");
		throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
	}
	const data = (await res.json()) as {
		choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
	};
	const content = data.choices?.[0]?.message?.content;
	if (typeof content === "string") return content.trim();
	if (Array.isArray(content)) {
		return content
			.filter((part) => typeof part.text === "string")
			.map((part) => part.text!)
			.join("")
			.trim();
	}
	return "";
}

/**
 * Polishes `transcript` using the requested `model` (default: `google/gemini-2.5-flash-lite`) via Pi Roam's configured
 * model providers. Sends WAV audio alongside the transcript for audio-capable models, falling back to text-only if the
 * gateway rejects `input_audio`, and falling back to the original transcript on any error.
 */
export async function polishTranscript(
	self: ObjectSelf<PiRoamPrincipal>,
	args: {
		readonly transcript: string;
		readonly pcmBase64?: string | undefined;
		readonly sampleRate?: number | undefined;
		readonly model?: string | undefined;
	},
	ctx: Context,
): Promise<{ readonly text: string; readonly polished: boolean; readonly modelUsed?: string | undefined }> {
	const model = args.model?.trim() || DEFAULT_MODEL;
	if (model === "off") return { text: args.transcript, polished: false };

	const preset = POLISH_PRESETS.find((p) => p.id === model);
	const wantsAudio = preset ? preset.audio : /gemini|inkling-small/i.test(model);

	let wavBase64: string | undefined;
	if (wantsAudio && args.pcmBase64 && args.sampleRate) {
		const raw = Buffer.from(args.pcmBase64, "base64");
		const count = Math.floor(raw.byteLength / 2);
		if (count > 0) {
			const pcm = new Int16Array(count);
			for (let i = 0; i < count; i += 1) pcm[i] = raw.readInt16LE(i * 2);
			wavBase64 = encodeWav(pcm, args.sampleRate).toString("base64");
		}
	}

	const auth = await authorizeForModel(self, model, ctx);
	if (auth === undefined) {
		return { text: args.transcript, polished: false };
	}

	try {
		if (wavBase64 !== undefined) {
			try {
				const text = await callChatCompletion(auth, model, args.transcript, wavBase64);
				if (text !== "") return { text, polished: true, modelUsed: model };
			} catch {
				// Gateway/model rejected input_audio — fall back to text-only cleanup with the same model.
			}
		}
		const text = await callChatCompletion(auth, model, args.transcript, undefined);
		if (text !== "") return { text, polished: true, modelUsed: model };
		return { text: args.transcript, polished: false };
	} catch {
		return { text: args.transcript, polished: false };
	}
}
