// The Ghost Author plugin's shared contract: structured completion service, GPT Luna / Inkling 2 preferences, and parsers.

import { arr, bool, int, method, num, obj, oneOf, opt, PersonId, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { ghostAuthorPlugin } from "./plugin.ts";

export const GHOST_PRESETS = [
	{ id: "openai/gpt-6-luna", label: "GPT-6 Luna (default)" },
	{ id: "~openai/gpt-luna-latest", label: "GPT Luna Latest" },
	{ id: "thinkingmachines/inkling-2-small", label: "Inkling 2 Small" },
	{ id: "thinkingmachines/inkling-2-mini", label: "Inkling 2 Mini" },
	{ id: "off", label: "Off" },
] as const;

export type GhostPresetId = (typeof GHOST_PRESETS)[number]["id"];

/** User preference in Pi Roam Settings for which model generates inline ghost completions. */
export const GhostAuthorModel = ghostAuthorPlugin.preference<GhostPresetId>("model", {
	version: 1,
	schema: oneOf(
		"openai/gpt-6-luna",
		"~openai/gpt-luna-latest",
		"thinkingmachines/inkling-2-small",
		"thinkingmachines/inkling-2-mini",
		"off",
	),
	default: "openai/gpt-6-luna",
});

/** Lifecycle outcome of a ghost completion firing. */
export const GhostOutcome = oneOf("shown", "accepted", "dismissed", "late", "suppressed");
export type GhostOutcome = Static<typeof GhostOutcome>;

/** One recorded completion trace for live tuning & inspection. */
export const GhostTraceEntry = obj({
	id: str(),
	ts: str(),
	model: str(),
	api: str(),
	phase: str(),
	mode: str(),
	latencyMs: int(),
	confidence: opt(num()),
	outcome: GhostOutcome,
	prefix: str(),
	examplesCount: int(),
	composedPrompt: str(),
	raw: str(),
	completion: str(),
	error: opt(str()),
});
export type GhostTraceEntry = Static<typeof GhostTraceEntry>;

/** Server remote object serving structured personalized ghost completions, outcome telemetry, and debug traces. */
export const GhostAuthorService = ghostAuthorPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: {},
	methods: {
		complete: method(
			obj({
				prefix: str({ max: 2_000 }),
				suffix: opt(str({ max: 2_000 })),
				recentContext: opt(str({ max: 4_000 })),
				recentSteps: opt(str({ max: 1_500 })),
				phase: opt(oneOf("reply", "steering")),
				model: opt(str({ max: 128 })),
			}),
			obj({
				traceId: str(),
				completion: str(),
				mode: oneOf("empty", "continuation"),
			}),
		),
		outcome: method(
			obj({
				traceId: str({ min: 1, max: 64 }),
				outcome: GhostOutcome,
			}),
			obj({ ok: bool() }),
		),
		record: method(
			obj({
				text: str({ min: 1, max: 2_000 }),
				accepted: opt(bool()),
			}),
			obj({ ok: bool() }),
		),
		recentTraces: method(obj({}), obj({ traces: arr(GhostTraceEntry) })),
	},
});

export const GHOST_JSON_SCHEMA = {
	type: "object",
	additionalProperties: false,
	properties: {
		continuation: {
			type: "string",
			description: "Exact raw text to append at the user's cursor (1 to 3 concise sentences, no repeated prefix, no em-dashes).",
		},
		confidence: {
			type: "number",
			description: "Confidence from 0.0 to 1.0 that the user would actually want this continuation.",
		},
	},
	required: ["continuation", "confidence"],
} as const;

export const GHOST_SYSTEM_PROMPT = [
	"You co-author the user's next message in an AI coding chat composer, matching their exact casual engineering voice and habits from their past prompts.",
	"Respond ONLY with JSON matching the schema: { \"continuation\": string, \"confidence\": number }.",
	"Put ONLY the raw text to append right at the cursor in `continuation` (no quotes, no markdown fences, no em-dashes).",
	"You may finish the current sentence and add 1 to 2 concrete follow-up sentences.",
	"Never repeat words or phrases already in the user's draft; genuinely advance their thought.",
	"If nothing specific or useful fits, set `continuation` to \"\" and `confidence` to 0.",
].join(" ");

/**
 * Smart head+tail compaction for a long message or tool step so the opening topic and closing conclusion/question
 * are both preserved instead of blindly slicing one end.
 */
export function compactText(raw: string, maxChars: number): string {
	const clean = raw.replace(/\s+/g, " ").trim();
	if (clean.length <= maxChars) return clean;
	const headLen = Math.max(40, Math.floor(maxChars * 0.34));
	const tailLen = Math.max(40, maxChars - headLen - 3);
	return `${clean.slice(0, headLen).trimEnd()} … ${clean.slice(clean.length - tailLen).trimStart()}`;
}

/** Formats live agent tool steps with an explicit omission marker when more than `keep` steps ran in the current turn. */
export function formatCompactedSteps(steps: readonly string[], keep = 3, maxCharsPerStep = 260): string {
	const cleaned = steps.map((s) => compactText(s, maxCharsPerStep)).filter((s) => s !== "");
	if (cleaned.length === 0) return "";
	const omitted = Math.max(0, cleaned.length - keep);
	const shown = cleaned.slice(-keep).map((s) => `- ${s}`);
	if (omitted > 0) {
		shown.unshift(`- … (${omitted} earlier tool step${omitted === 1 ? "" : "s"} omitted)`);
	}
	return shown.join("\n");
}

/** Removes echoed prefix or wrapping quotes from a raw model completion while allowing multi-sentence continuations. */
export function cleanGhostCompletion(raw: string, prefix: string): string {
	let out = raw.replace(/^["'`]+|["'`]+$/g, "").replace(/\r\n/g, "\n").trimEnd();
	if (out.trim() === "") return "";
	out = out.replace(/\n{3,}/g, "\n\n");
	if (prefix !== "" && out.toLowerCase().startsWith(prefix.toLowerCase())) {
		out = out.slice(prefix.length);
	}
	if (prefix === "") {
		out = out.trim();
	} else if (prefix.endsWith(" ") || prefix.endsWith("\n")) {
		out = out.replace(/^[ \t]+/, "");
	} else if (out !== "" && !/^[\s.,!?;:)'"-]/.test(out)) {
		if (!out.startsWith(" ")) out = ` ${out}`;
	}
	return out.slice(0, 340);
}

/** Parses structured `{ continuation, confidence }` output and returns both cleaned text and parsed confidence. */
export function parseStructuredResult(
	raw: string,
	prefix: string,
	minConfidence = 0.4,
): { readonly completion: string; readonly confidence: number | undefined } {
	const trimmed = raw.trim();
	if (trimmed === "") return { completion: "", confidence: undefined };
	const unwrapped = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
	if (unwrapped.startsWith("{")) {
		try {
			const parsed = JSON.parse(unwrapped) as { continuation?: unknown; confidence?: unknown };
			const conf = typeof parsed.confidence === "number" ? parsed.confidence : undefined;
			if (conf !== undefined && conf < minConfidence) return { completion: "", confidence: conf };
			if (typeof parsed.continuation === "string") {
				return { completion: cleanGhostCompletion(parsed.continuation, prefix), confidence: conf };
			}
			return { completion: "", confidence: conf };
		} catch {
			return { completion: "", confidence: undefined };
		}
	}
	return { completion: cleanGhostCompletion(trimmed, prefix), confidence: undefined };
}

/** Parses structured `{ continuation, confidence }` output (with confidence gating >= 0.4) and cleans the text. */
export function parseStructuredCompletion(raw: string, prefix: string, minConfidence = 0.4): string {
	return parseStructuredResult(raw, prefix, minConfidence).completion;
}
