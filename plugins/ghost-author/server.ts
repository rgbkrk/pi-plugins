// The Ghost Author plugin's server facet: SQLite FTS5 personal prompt corpus + structured JSON ghost completions
// supporting OpenAI Responses API (GPT-6 Luna), OpenAI Chat Completions (Inkling 2 Small/Mini), and Gemini.

import { mkdirSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
	allow,
	type Context,
	constant,
	defineFacet,
	deny,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { ModelId, ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { ServerRuntime, Things, thingAs } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import {
	GHOST_JSON_SCHEMA,
	GHOST_PRESETS,
	GHOST_SYSTEM_PROMPT,
	GhostAuthorModel,
	GhostAuthorService,
	type GhostOutcome,
	type GhostTraceEntry,
	parseStructuredResult,
} from "./contract.ts";
import { PromptCorpusDb } from "./corpus.ts";

const NOT_PERSON = deny("ghost-author: only a signed-in person may use ghost completions");
const DEFAULT_MODEL = GHOST_PRESETS[0].id;

type ResolvedCall = {
	readonly api: string;
	readonly baseUrl: string;
	readonly headers: Record<string, string>;
};

const TRACE_LOG_PATH = path.join(os.homedir(), ".pi-ghost-author", "completions.jsonl");
const MAX_RING_TRACES = 25;
const traceRing: GhostTraceEntry[] = [];

function recordCompletionTrace(entry: Omit<GhostTraceEntry, "ts">): void {
	const full: GhostTraceEntry = { ts: new Date().toISOString(), ...entry };
	traceRing.unshift(full);
	if (traceRing.length > MAX_RING_TRACES) traceRing.length = MAX_RING_TRACES;
	try {
		mkdirSync(path.dirname(TRACE_LOG_PATH), { recursive: true });
		void appendFile(TRACE_LOG_PATH, `${JSON.stringify(full)}\n`, "utf8").catch(() => {});
	} catch {
		// Non-fatal.
	}
}

function updateTraceOutcome(traceId: string, outcome: GhostOutcome): void {
	const idx = traceRing.findIndex((t) => t.id === traceId);
	if (idx !== -1) {
		traceRing[idx] = { ...traceRing[idx]!, outcome };
	}
	try {
		mkdirSync(path.dirname(TRACE_LOG_PATH), { recursive: true });
		void appendFile(
			TRACE_LOG_PATH,
			`${JSON.stringify({ ts: new Date().toISOString(), event: "outcome", id: traceId, outcome })}\n`,
			"utf8",
		).catch(() => {});
	} catch {
		// Non-fatal.
	}
}

/** OpenAI Responses API (`/responses`) with `reasoning: { effort: "low" }` and strict JSON schema output. */
async function callOpenAiResponses(resolved: ResolvedCall, model: string, userPrompt: string): Promise<string> {
	const url = resolved.baseUrl.endsWith("/responses") ? resolved.baseUrl : `${resolved.baseUrl}/responses`;
	const res = await fetch(url, {
		method: "POST",
		headers: resolved.headers,
		body: JSON.stringify({
			model,
			instructions: GHOST_SYSTEM_PROMPT,
			input: userPrompt,
			reasoning: { effort: "low" },
			max_output_tokens: 640,
			text: {
				format: {
					type: "json_schema",
					name: "ghost_completion",
					strict: true,
					schema: GHOST_JSON_SCHEMA,
				},
			},
		}),
	});
	if (!res.ok) return "";
	const data = (await res.json()) as {
		output_text?: string;
		output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
	};
	if (typeof data.output_text === "string" && data.output_text.trim() !== "") return data.output_text;
	const texts: string[] = [];
	for (const item of data.output ?? []) {
		for (const part of item.content ?? []) {
			if (typeof part.text === "string") texts.push(part.text);
		}
	}
	return texts.join("");
}

/** OpenAI Chat Completions API (`/chat/completions`) with `reasoning: { effort: "low" }` and strict JSON schema output. */
async function callOpenAiChat(resolved: ResolvedCall, model: string, userPrompt: string): Promise<string> {
	const url = resolved.baseUrl.endsWith("/chat/completions")
		? resolved.baseUrl
		: `${resolved.baseUrl}/chat/completions`;
	const res = await fetch(url, {
		method: "POST",
		headers: resolved.headers,
		body: JSON.stringify({
			model,
			temperature: 0.3,
			max_tokens: 640,
			reasoning: { effort: "low" },
			response_format: {
				type: "json_schema",
				json_schema: {
					name: "ghost_completion",
					strict: true,
					schema: GHOST_JSON_SCHEMA,
				},
			},
			messages: [
				{ role: "system", content: GHOST_SYSTEM_PROMPT },
				{ role: "user", content: userPrompt },
			],
		}),
	});
	if (!res.ok) return "";
	const data = (await res.json()) as {
		choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
	};
	const content = data.choices?.[0]?.message?.content;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.filter((part) => typeof part.text === "string")
			.map((part) => part.text!)
			.join("");
	}
	return "";
}

function buildCompletionPrompt(
	prefix: string,
	suffix: string | undefined,
	recentContext: string | undefined,
	recentSteps: string | undefined,
	examples: readonly string[],
	phase: "reply" | "steering" = "reply",
): string {
	const lines: string[] = [];
	if (examples.length > 0) {
		lines.push("Examples of how this user actually writes prompts:");
		for (const ex of examples) lines.push(`- ${ex}`);
		lines.push("");
	}
	if (recentContext?.trim()) {
		lines.push("Recent conversation (last 5 messages):");
		lines.push(recentContext.trim().slice(-3_400));
		lines.push("");
	}
	if (recentSteps?.trim()) {
		lines.push("Live agent activity (current turn, last 3 steps):");
		lines.push(recentSteps.trim().slice(-1_200));
		lines.push("");
	}
	const hasSuffix = Boolean(suffix && suffix.trim() !== "");
	if (prefix.trim() === "" && !hasSuffix) {
		if (phase === "steering") {
			lines.push(
				"The agent is currently mid-turn working on the user's last message (see Live agent activity above). " +
					"Do NOT reword, repeat, or paraphrase the user's last message! " +
					"Only predict a concise mid-run steering nudge or follow-up the user might queue next reacting to the agent's current steps (e.g. a concrete constraint, edge case, or next step). " +
					"If there is nothing genuinely new to steer yet, set continuation to \"\" and confidence to 0.",
			);
		} else {
			lines.push(
				"The user's composer is currently empty after the assistant's reply. Never rephrase the user's previous message. Predict a natural, concrete next prompt (1 to 2 sentences) that moves the conversation forward:",
			);
		}
	} else if (hasSuffix) {
		lines.push(`Text BEFORE cursor:\n${prefix}`);
		lines.push(`Text AFTER cursor:\n${suffix}`);
		lines.push(
			"Fill-in-the-middle: predict ONLY the short missing words to insert AT the cursor so BEFORE + insertion + AFTER reads seamlessly. Never repeat any words from Text AFTER cursor.",
		);
	} else {
		lines.push(`Current partial draft (cursor at the end):\n${prefix}`);
		lines.push(
			"Predict ONLY the natural continuation (finish the thought, optionally 1 more sentence) to append right after the cursor without repeating phrases already in the draft.",
		);
	}
	return lines.join("\n");
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [GhostAuthorModel]);
	const corpus = new PromptCorpusDb();
	try {
		corpus.backfillIfNeeded();
	} catch {
		// Non-fatal.
	}

	host.serve(
		GhostAuthorService,
		(_params, _principal, _admission, objSelf) => {
			const runtime = objSelf.registry(ServerRuntime);
			const definitions = objSelf.registry(ModelDefinitions);
			const asProvider = thingAs(objSelf, ModelProvider);

			const resolveCall = async (modelId: string, lifetime: Context): Promise<ResolvedCall | undefined> => {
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

							let def = (await list.definition?.({ provider: providerId, model: modelId as ModelId }, serverCtx)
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

							const authorize = ref.authorize;
							if (!authorize) continue;
							const authorized = await authorize({ model: modelId as ModelId }, serverCtx);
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

							return { api: def?.api ?? "openai-completions", baseUrl, headers };
						} catch {
							// Try next provider.
						}
					}
					return undefined;
				}, lifetime);
			};

			return {
				complete: async ({ prefix, suffix, recentContext, recentSteps, phase, model }, ctx) => {
					const traceId = crypto.randomUUID();
					const chosen = model?.trim() || DEFAULT_MODEL;
					const mode = prefix.trim() === "" && !(suffix && suffix.trim()) ? ("empty" as const) : ("continuation" as const);
					const resolvedPhase = phase ?? "reply";
					if (chosen === "off") return { traceId, completion: "", mode };

					const resolved = await resolveCall(chosen, ctx);
					if (resolved === undefined) return { traceId, completion: "", mode };

					const query = `${recentContext ?? ""} ${recentSteps ?? ""} ${prefix} ${suffix ?? ""}`.trim();
					const examples = corpus.examplesFor(query, 8);
					const userPrompt = buildCompletionPrompt(prefix, suffix, recentContext, recentSteps, examples, resolvedPhase);

					const startedAt = Date.now();
					try {
						const raw =
							resolved.api === "openai-responses"
								? await callOpenAiResponses(resolved, chosen, userPrompt)
								: await callOpenAiChat(resolved, chosen, userPrompt);
						const { completion, confidence } = parseStructuredResult(raw, prefix);
						recordCompletionTrace({
							id: traceId,
							model: chosen,
							api: resolved.api,
							phase: resolvedPhase,
							mode,
							latencyMs: Date.now() - startedAt,
							...(confidence !== undefined ? { confidence } : {}),
							outcome: completion ? "shown" : "suppressed",
							prefix: prefix.slice(0, 400),
							examplesCount: examples.length,
							composedPrompt: userPrompt,
							raw: raw.slice(0, 600),
							completion,
						});
						return { traceId, completion, mode };
					} catch (err) {
						recordCompletionTrace({
							id: traceId,
							model: chosen,
							api: resolved.api,
							phase: resolvedPhase,
							mode,
							latencyMs: Date.now() - startedAt,
							outcome: "suppressed",
							prefix: prefix.slice(0, 400),
							examplesCount: examples.length,
							composedPrompt: userPrompt,
							raw: "",
							completion: "",
							error: err instanceof Error ? err.message : String(err),
						});
						return { traceId, completion: "", mode };
					}
				},
				outcome: async ({ traceId, outcome }) => {
					updateTraceOutcome(traceId, outcome);
					return { ok: true };
				},
				record: async ({ text, accepted }) => {
					corpus.record(text, accepted === true);
					return { ok: true };
				},
				recentTraces: async () => ({ traces: [...traceRing] }),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : NOT_PERSON),
		},
	);
});
