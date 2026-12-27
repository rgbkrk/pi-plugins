// Server-side LLM polish pass for dictated transcripts (with optional audio attachment).
// Resolves the requested model's definition (`ModelDefinitions`: baseUrl, api) and live auth (`ModelProvider.authorize`)
// from any ModelProvider configured on this Pi (e.g. Kilo Gateway) — zero hardcoded API keys.

import {
	type Context,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type Self,
	until,
} from "@earendil-works/pi-roam/v1";
import { ModelId, ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { ServerRuntime, Things, thingAs } from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import { POLISH_PRESETS } from "./contract.ts";
import { encodeWav } from "./daemon-client.ts";

const SYSTEM_PROMPT = [
	"You clean up voice-dictated messages for a software engineer.",
	"Use the attached audio (when provided) together with the rough Whisper transcript and recent conversation context to produce the exact intended message.",
	"Use the conversation context to disambiguate homophones, technical terms, proper nouns, and intent while preserving the speaker's exact meaning, tone, and wording.",
	"Fix punctuation and verbal false starts, but never introduce em-dashes (—) or en-dashes (–); use plain commas, periods, or parentheses instead. Never summarize, never answer the message, and never add commentary.",
	"Output ONLY the cleaned message text.",
].join(" ");

const DEFAULT_MODEL = POLISH_PRESETS[0].id;

type ResolvedModelCall = {
	readonly api: string;
	readonly baseUrl: string;
	readonly apiKey?: string | undefined;
	readonly headers: Record<string, string>;
};

/**
 * Builds a `polish` handler bound to `self` inside `host.serve`'s factory (where `self.registry` and `thingAs` are
 * valid). Resolves the requested model's definition (`ModelDefinitions`) and live auth (`ModelProvider.authorize`)
 * from any configured `ModelProvider` on this Pi.
 */
export function createPolisher(self: Self<PiRoamPrincipal>) {
	const runtime = self.registry(ServerRuntime);
	const definitions = self.registry(ModelDefinitions);
	const asProvider = thingAs(self, ModelProvider);

	const resolveModelCall = async (modelId: string, lifetime: Context): Promise<ResolvedModelCall | undefined> => {
		const defs = definitions.value;
		return runtime.value.host.root(async (serverCtx) => {
			const things = await serverCtx.get(Things, {});
			const list = await serverCtx.get(SessionModels, { workspace: PI_WORKSPACE, agents: "new" });
			await until(list.complete, (complete) => complete, serverCtx);

			for (const providerId of list.providers.value) {
				try {
					const ref = await asProvider({ workspace: PI_WORKSPACE, thing: providerId }, serverCtx);
					const watch = await ref.models.watch(serverCtx);
					const hasModel = watch.value.rows.some((row) => row.model === modelId);
					await watch.stop();
					if (!hasModel) continue;

					let def = (await list.definition
						?.({ provider: providerId, model: modelId as ModelId }, serverCtx)
						.catch(() => undefined)) as
						| { api?: string; baseUrl?: string; headers?: Record<string, string> }
						| undefined;
					if (def === undefined) {
						const kind = await things.kindOf({ thing: providerId }, serverCtx);
						const defSource = kind === null ? undefined : defs.get(kind)?.value;
						def = (await defSource?.definition(providerId, modelId as ModelId, serverCtx)) as
							| { api?: string; baseUrl?: string; headers?: Record<string, string> }
							| undefined;
					}

					const authorized = await ref.authorize?.({ model: modelId as ModelId }, serverCtx);
					if (authorized === undefined) continue;
					const baseUrl = (authorized.auth.baseUrl ?? def?.baseUrl ?? "").replace(/\/+$/, "");
					if (baseUrl === "") continue;

					const headers: Record<string, string> = { "Content-Type": "application/json" };
					if (def?.headers) {
						for (const [k, v] of Object.entries(def.headers)) headers[k] = v;
					}
					if (authorized.auth.headers) {
						for (const [k, v] of Object.entries(authorized.auth.headers)) {
							if (v !== null) headers[k] = v;
						}
					}
					if (authorized.auth.apiKey && !headers.Authorization && !headers.authorization) {
						headers.Authorization = `Bearer ${authorized.auth.apiKey}`;
					}

					return {
						api: def?.api ?? "openai-completions",
						baseUrl,
						apiKey: authorized.auth.apiKey,
						headers,
					};
				} catch {
					// Try next provider.
				}
			}
			return undefined;
		}, lifetime);
	};

	return async (
		args: {
			readonly transcript: string;
			readonly pcm?: Int16Array | undefined;
			readonly sampleRate?: number | undefined;
			readonly model?: string | undefined;
			readonly recentContext?: string | undefined;
		},
		ctx: Context,
	): Promise<{
		readonly text: string;
		readonly polished: boolean;
		readonly modelUsed?: string | undefined;
		readonly error?: string | undefined;
	}> => {
		const model = args.model?.trim() || DEFAULT_MODEL;
		if (model === "off") return { text: args.transcript, polished: false };

		const preset = POLISH_PRESETS.find((p) => p.id === model);
		const wantsAudio = preset ? preset.audio : /gemini|inkling-small/i.test(model);

		let wavBase64: string | undefined;
		if (wantsAudio && args.pcm && args.pcm.length > 0 && args.sampleRate) {
			wavBase64 = encodeWav(args.pcm, args.sampleRate).toString("base64");
		}

		const resolved = await resolveModelCall(model, ctx);
		if (resolved === undefined) {
			return { text: args.transcript, polished: false, error: `No configured provider offers ${model}` };
		}

		try {
			if (wavBase64 !== undefined) {
				try {
					const text = await runPolishCall(resolved, model, args.transcript, wavBase64, args.recentContext);
					if (text !== "") return { text, polished: true, modelUsed: model };
				} catch {
					// Model/gateway rejected audio — fall back to text-only polish with the same model.
				}
			}
			const text = await runPolishCall(resolved, model, args.transcript, undefined, args.recentContext);
			if (text !== "") return { text, polished: true, modelUsed: model };
			return { text: args.transcript, polished: false, error: "Polish returned empty text" };
		} catch (err) {
			return {
				text: args.transcript,
				polished: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	};
}

function buildUserPrompt(transcript: string, recentContext?: string): string {
	const ctx = recentContext?.trim();
	if (ctx) {
		return [
			"Recent conversation context (use to disambiguate meaning and spelling; do NOT answer it):",
			ctx,
			"",
			"Rough Whisper transcript:",
			transcript,
			"",
			"Return ONLY the cleaned message text:",
		].join("\n");
	}
	return `Rough Whisper transcript:\n${transcript}\n\nReturn ONLY the cleaned message text:`;
}

/** Native Gemini `generateContent` call with optional inline WAV audio. */
async function callGeminiGenerateContent(
	resolved: ResolvedModelCall,
	model: string,
	transcript: string,
	wavBase64: string | undefined,
	recentContext: string | undefined,
): Promise<string> {
	const modelPath = model.startsWith("models/") ? model : `models/${model}`;
	const url = `${resolved.baseUrl}/${modelPath}:generateContent`;
	const parts: Array<Record<string, unknown>> = [{ text: buildUserPrompt(transcript, recentContext) }];
	if (wavBase64 !== undefined) {
		parts.push({
			inlineData: {
				mimeType: "audio/wav",
				data: wavBase64,
			},
		});
	}

	const res = await fetch(url, {
		method: "POST",
		headers: resolved.headers,
		body: JSON.stringify({
			systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
			contents: [{ role: "user", parts }],
			generationConfig: { temperature: 0.1 },
		}),
	});
	if (!res.ok) {
		const body = await res.text().catch(() => "");
		throw new Error(`HTTP ${res.status}: ${body.slice(0, 180)}`);
	}
	const data = (await res.json()) as {
		candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
	};
	const textParts = data.candidates?.[0]?.content?.parts ?? [];
	return textParts
		.filter((p) => typeof p.text === "string")
		.map((p) => p.text!)
		.join("")
		.trim();
}

/** OpenAI-compatible `chat/completions` call with optional WAV `input_audio`. */
async function callOpenAiChat(
	resolved: ResolvedModelCall,
	model: string,
	transcript: string,
	wavBase64: string | undefined,
	recentContext: string | undefined,
): Promise<string> {
	const url = resolved.baseUrl.endsWith("/chat/completions")
		? resolved.baseUrl
		: `${resolved.baseUrl}/chat/completions`;

	const promptText = buildUserPrompt(transcript, recentContext);
	const userContent =
		wavBase64 !== undefined
			? [
					{
						type: "text",
						text: promptText,
					},
					{
						type: "input_audio",
						input_audio: { data: wavBase64, format: "wav" },
					},
				]
			: promptText;

	const res = await fetch(url, {
		method: "POST",
		headers: resolved.headers,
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
		throw new Error(`HTTP ${res.status}: ${body.slice(0, 180)}`);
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

async function runPolishCall(
	resolved: ResolvedModelCall,
	model: string,
	transcript: string,
	wavBase64: string | undefined,
	recentContext: string | undefined,
): Promise<string> {
	if (resolved.api === "google-generative-ai") {
		return callGeminiGenerateContent(resolved, model, transcript, wavBase64, recentContext);
	}
	return callOpenAiChat(resolved, model, transcript, wavBase64, recentContext);
}


