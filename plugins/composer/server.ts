// The Rich Composer plugin's server facet: registers `ComposerRefineModel` preference and serves `ComposerRefiner`
// using Pi Roam's configured `ModelProvider`s (`SessionModels` + `ModelProvider.authorize`, zero hardcoded keys).
// Serves `ComposerShell`: a signed-in person's `!command`, run where the agents' bash runs (the session's machine
// and folder), its output returned to their composer; never written into the conversation by itself.

import {
	allow,
	type Context,
	constant,
	defineFacet,
	deny,
	forbidden,
	invalid,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type Self,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ModelId, ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	callerKey,
	callerOfPrincipal,
	ServerRuntime,
	SessionAccess,
	thingAs,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import {
	machineDenial,
	MachineConnections,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	buildRefineUserPrompt,
	cleanSessionTitle,
	ComposerRefineModel,
	ComposerRefiner,
	ComposerShell,
	REFINE_PRESETS,
	REFINE_SYSTEM_PROMPT,
	SHELL_OUTPUT_BYTES,
	SHELL_OUTPUT_LINES,
	SHELL_TIMEOUT_MS,
} from "./contract.ts";

const NOT_PERSON = deny("composer: only a signed-in person may refine prompts");
const NOT_PERSON_SHELL = deny("composer: only a signed-in person may run commands");
const DEFAULT_MODEL = REFINE_PRESETS[0].id;

type ResolvedCall = {
	readonly api: string;
	readonly baseUrl: string;
	readonly headers: Record<string, string>;
};

async function callGemini(resolved: ResolvedCall, model: string, userPrompt: string): Promise<string> {
	const modelPath = model.startsWith("models/") ? model : `models/${model}`;
	const url = `${resolved.baseUrl}/${modelPath}:generateContent`;
	const res = await fetch(url, {
		method: "POST",
		headers: resolved.headers,
		body: JSON.stringify({
			systemInstruction: { parts: [{ text: REFINE_SYSTEM_PROMPT }] },
			contents: [{ role: "user", parts: [{ text: userPrompt }] }],
			generationConfig: { temperature: 0.2 },
		}),
	});
	if (!res.ok) {
		const body = await res.text().catch(() => "");
		throw new Error(`HTTP ${res.status}: ${body.slice(0, 180)}`);
	}
	const data = (await res.json()) as {
		candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
	};
	return (data.candidates?.[0]?.content?.parts ?? [])
		.filter((p) => typeof p.text === "string")
		.map((p) => p.text!)
		.join("")
		.trim();
}

async function callOpenAi(resolved: ResolvedCall, model: string, userPrompt: string): Promise<string> {
	const url = resolved.baseUrl.endsWith("/chat/completions")
		? resolved.baseUrl
		: `${resolved.baseUrl}/chat/completions`;
	const res = await fetch(url, {
		method: "POST",
		headers: resolved.headers,
		body: JSON.stringify({
			model,
			temperature: 0.2,
			messages: [
				{ role: "system", content: REFINE_SYSTEM_PROMPT },
				{ role: "user", content: userPrompt },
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

const SESSION_NAME_SYSTEM_PROMPT = [
	"You name chat and coding sessions based on the user's first message.",
	"Return ONLY a concise, topical 2 to 5 word title in Title Case.",
	"Rules:",
	"- Plain text only: no quotes, no markdown, no emojis, no trailing punctuation.",
	"- Keep it under 48 characters and easy to scan in a sidebar or @mention list.",
	"- Capture the concrete topic (e.g. 'Composer Bang Commands', 'Worktree APFS Bootstrap', 'Pages Auth Fix').",
].join("\n");

/** Ordered fallback chain for fast session naming: local Inkling 2 Mini first, then Kilo Inkling 2 Small. */
export const SESSION_NAMER_CHAIN: ReadonlyArray<{ readonly model: string; readonly timeoutMs: number }> = [
	{ model: "thinkingmachines/Inkling-2-Mini", timeoutMs: 2_500 },
	{ model: "thinkingmachines/inkling-2-small", timeoutMs: 6_000 },
	{ model: "thinkingmachines/inkling-2-mini", timeoutMs: 6_000 },
];

async function callOpenAiTitle(resolved: ResolvedCall, model: string, prompt: string, timeoutMs: number): Promise<string> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(`${resolved.baseUrl}/chat/completions`, {
			method: "POST",
			headers: resolved.headers,
			signal: controller.signal,
			body: JSON.stringify({
				model,
				temperature: 0.2,
				max_tokens: 32,
				messages: [
					{ role: "system", content: SESSION_NAME_SYSTEM_PROMPT },
					{ role: "user", content: prompt.slice(0, 1_500) },
				],
			}),
		});
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
		return json.choices?.[0]?.message?.content?.trim() ?? "";
	} finally {
		clearTimeout(timer);
	}
}

function createRefiner(self: Self<PiRoamPrincipal>) {
	const runtime = self.registry(ServerRuntime);
	const definitions = self.registry(ModelDefinitions);
	const asProvider = thingAs(self, ModelProvider);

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

					if (ref.authorize === undefined) continue;
					const authorized = await ref.authorize({ model: modelId as ModelId }, serverCtx);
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
						headers,
					};
				} catch {
					// Try next provider.
				}
			}
			return undefined;
		}, lifetime);
	};

	const refine = async (
		args: {
			readonly text: string;
			readonly recentContext?: string | undefined;
			readonly model?: string | undefined;
		},
		ctx: Context,
	) => {
		const model = args.model?.trim() || DEFAULT_MODEL;
		const resolved = await resolveCall(model, ctx);
		if (resolved === undefined) {
			return { text: args.text, refined: false, error: `No configured provider offers ${model}` };
		}
		const userPrompt = buildRefineUserPrompt(args.text, args.recentContext);
		try {
			const out =
				resolved.api === "google-generative-ai"
					? await callGemini(resolved, model, userPrompt)
					: await callOpenAi(resolved, model, userPrompt);
			if (out === "") return { text: args.text, refined: false, error: "Refiner returned empty text" };
			return { text: out, refined: true, modelUsed: model };
		} catch (err) {
			return {
				text: args.text,
				refined: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	};

	const nameSession = async (args: { readonly prompt: string }, ctx: Context) => {
		const trimmed = args.prompt.trim();
		if (trimmed.length < 4) return {};
		for (const candidate of SESSION_NAMER_CHAIN) {
			const resolved = await resolveCall(candidate.model, ctx);
			if (resolved === undefined) continue;
			try {
				const raw = await callOpenAiTitle(resolved, candidate.model, trimmed, candidate.timeoutMs);
				const title = cleanSessionTitle(raw);
				if (title !== undefined) {
					return { title, modelUsed: candidate.model };
				}
			} catch {
				// Local model offline or timed out -> try next fallback in chain.
			}
		}
		return {};
	};

	return { refine, nameSession };
}


/**
 * The person's command runner behind `ComposerShell`: where the agents' bash runs — the session's machine and
 * folder — reached as the caller, with the person needing Use on that machine there. The output never enters the
 * conversation on its own; the composer decides what, if anything, to submit.
 */
function createShell(self: Self<PiRoamPrincipal>, principal: PiRoamPrincipal) {
	const runtime = self.registry(ServerRuntime);
	const keep = self.registry(MachineConnections);
	const caller = callerOfPrincipal(principal);
	if (caller.kind !== "person") throw forbidden("composer: only a person may run commands");

	return async (
		args: { readonly session: SessionId; readonly command: string },
		ctx: Context,
	) => {
		const command = args.command.trim();
		if (command === "") throw invalid("args", "composer: the command is empty");
		return runtime.value.host.root(async (serverCtx) => {
			// Where the session works, read as the caller: not let in, or nowhere, refuses the command.
			const access = await serverCtx.get(SessionAccess, {
				session: args.session,
				callerKey: callerKey(principal),
			});
			let location: Location | null = null;
			try {
				const peek = await until(access.answer, (value) => value !== undefined, serverCtx);
				if (peek === null) throw forbidden("composer: you are not let in on this session");
				const agent = await serverCtx.get(AgentKind.contract, {
					workspace: args.session,
					thing: peek.agentThing,
				});
				try {
					const { rows } = await until(agent.conversations, (value) => value !== undefined, serverCtx);
					const own = await until(agent.location, (value) => value !== undefined, serverCtx);
					const main = await until(agent.main, (value) => value !== undefined, serverCtx);
					const mainRow = main === null ? undefined : rows.find((row) => row.conversation === main);
					location = mainRow === undefined ? own : mainRow.location;
				} finally {
					agent.release();
				}
			} finally {
				access.release();
			}
			if (location === null) {
				throw invalid("args", "composer: this session works nowhere; there is nowhere to run the command");
			}
			const { machine, folder }: { machine: MachineId; folder: string } = location;
			const things = await serverCtx.get(Things, {});
			// The machine rule: a person needs Use on the machine in the session, as the terminals plugin checks.
			const grant = await things.answerOf(
				{ workspace: args.session, thing: machine, callerKey: callerKey(principal) },
				serverCtx,
			);
			const denial = machineDenial(
				machine,
				caller,
				grant !== null && grant.implements === Machine.name ? grant : undefined,
			);
			if (denial !== undefined) throw forbidden(denial.text, { message: denial.message });
			const at = await reachMachine(things, keep.value, args.session, machine, serverCtx);
			if (at === undefined) throw new Error("composer: the machine can't be reached");
			// Only the tail of the output is kept, so a noisy command can't fill memory; the machine reports
			// what it omitted (`truncated`).
			let output = "";
			let truncated = false;
			const result = await at.env.exec(
				command,
				{
					cwd: folder,
					timeout: SHELL_TIMEOUT_MS,
					onOutput: (text: string, _execCtx: unknown, info: { skipped?: unknown }) => {
						output += text;
						if (output.length > SHELL_OUTPUT_BYTES) output = output.slice(-SHELL_OUTPUT_BYTES);
						if (info.skipped !== undefined) truncated = true;
					},
					window: {
						maxBytes: SHELL_OUTPUT_BYTES,
						maxLines: SHELL_OUTPUT_LINES,
						minIntervalMs: 100,
						bytesPerSecond: 1_048_576,
					},
				},
				serverCtx,
			);
			if (!result.ok) {
				if (result.error.code === "timeout") return { output, exitCode: -1, timedOut: true, truncated };
				const message = result.error.message;
				return {
					output: output === "" ? `Command could not run: ${message}` : output,
					exitCode: -1,
					timedOut: false,
					truncated,
				};
			}
			return { output, exitCode: result.value.exitCode, timedOut: false, truncated };
		}, ctx);
	};
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [ComposerRefineModel]);
	host.serve(
		ComposerRefiner,
		(_params, _principal, _admission, objSelf) => {
			const { refine, nameSession } = createRefiner(objSelf);
			return {
				refine: ({ text, recentContext, model }, ctx) => refine({ text, recentContext, model }, ctx),
				nameSession: ({ prompt }, ctx) => nameSession({ prompt }, ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : NOT_PERSON),
		},
	);
	host.serve(
		ComposerShell,
		(_params, principal, _admission, objSelf) => {
			const run = createShell(objSelf, principal);
			return {
				run: ({ session, command }, ctx) => run({ session, command }, ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : NOT_PERSON_SHELL),
		},
	);
});
