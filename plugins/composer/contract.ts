// The Rich Composer plugin's shared contract: server-side prompt refiner ("Tighten this", ⌘⇧R) and preference.

import { bool, int, method, obj, oneOf, opt, PersonId, Server, SessionId, str } from "@earendil-works/pi-roam/v1";
import { composerPlugin } from "./plugin.ts";

/** Fast, low-cost models suited for sub-second prompt tightening. */
export const REFINE_PRESETS = [
	{ id: "thinkingmachines/inkling-2-mini", label: "Inkling 2 Mini" },
	{ id: "thinkingmachines/inkling-2-small", label: "Inkling 2 Small" },
	{ id: "google/gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite" },
] as const;

export type RefinePresetId = (typeof REFINE_PRESETS)[number]["id"];

/** User preference in Pi Roam Settings for which model powers ⌘⇧R prompt tightening. */
export const ComposerRefineModel = composerPlugin.preference<RefinePresetId>("refine-model", {
	version: 1,
	schema: oneOf("thinkingmachines/inkling-2-mini", "thinkingmachines/inkling-2-small", "google/gemini-2.5-flash-lite"),
	default: "thinkingmachines/inkling-2-mini",
});


/**
 * How long a person's `!command` may run before Pi stops it, and how much of its output the composer keeps
 * (the tail, in bytes and lines).
 */
export const SHELL_TIMEOUT_MS = 20_000;
export const SHELL_OUTPUT_BYTES = 16 * 1024;
export const SHELL_OUTPUT_LINES = 500;

/**
 * Runs a shell command in the session's location (the machine and folder the main conversation works in, where
 * the agents' own bash runs) as the person who asked, for `!cmd` lines in the composer. The output is returned to
 * the composer, never written to the conversation: what reaches the model is whatever the person submits after.
 */
export const ComposerShell = composerPlugin.remote("shell", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: {},
	methods: {
		run: method(
			obj({
				/** The session whose location the command runs in. */
				session: SessionId,
				/** The command line, without the leading `!`. Runs through the machine's shell. */
				command: str({ min: 1, max: 4_000 }),
			}),
			obj({
				/** The output kept (the tail of merged stdout and stderr). */
				output: str(),
				/** The command's exit code; `-1` when it did not exit on its own (a timeout or an error). */
				exitCode: int(),
				/** Whether the command was stopped for taking too long. */
				timedOut: bool(),
				/** Whether output before the kept tail was dropped. */
				truncated: bool(),
			}),
		),
	},
});

/** Refinement modes supported by `ComposerRefiner`. */
export const RefineMode = oneOf("tighten");

/** Server remote object for tightening/structuring a prompt or selected passage via Pi Roam's configured providers. */
export const ComposerRefiner = composerPlugin.remote("refiner", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: {},
	methods: {
		refine: method(
			obj({
				text: str({ min: 1, max: 32_000 }),
				mode: opt(RefineMode),
				recentContext: opt(str({ max: 2_000 })),
				model: opt(str({ max: 128 })),
			}),
			obj({
				text: str(),
				refined: bool(),
				modelUsed: opt(str()),
				error: opt(str()),
			}),
		),
		nameSession: method(
			obj({
				prompt: str({ min: 1, max: 4_000 }),
			}),
			obj({
				title: opt(str({ max: 80 })),
				modelUsed: opt(str({ max: 128 })),
			}),
		),
	},
});

/** Sanitizes an LLM-generated session title into a clean 2–5 word topical name (max 48 chars). */
export function cleanSessionTitle(raw: string): string | undefined {
	const firstLine = raw
		.trim()
		.split(/\r?\n/)
		.map((l) => l.trim())
		.find((l) => l.length > 0);
	if (!firstLine) return undefined;
	const stripped = firstLine
		.replace(/^(?:title|session|name)\s*:\s*/i, "")
		.replace(/^["'`*#\-\s]+|["'`*#.\s!?]+$/g, "")
		.replace(/\s+/g, " ")
		.trim();
	if (stripped.length < 2) return undefined;
	return stripped.length <= 48 ? stripped : stripped.slice(0, 48).trimEnd();
}

export const REFINE_SYSTEM_PROMPT = [
	"You tighten and clarify draft prompts written by a software engineer for an AI coding assistant.",
	"Preserve the author's exact intent, every technical detail, file path, symbol name, code snippet, and any @mention tokens verbatim.",
	"Remove verbal filler, hedging, repetition, and rambling; improve clarity and structure only where it genuinely helps.",
	"Match the author's natural casual punctuation: never introduce em-dashes (—) or en-dashes (–) unless the author already used them; use plain commas, periods, or parentheses instead.",
	"Never answer the prompt, never add commentary or preamble, and never wrap the result in quotes or code fences unless they were already part of the prompt.",
	"Output ONLY the tightened prompt text.",
].join(" ");

/** Builds the user prompt sent to the refiner model. */
export function buildRefineUserPrompt(text: string, recentContext?: string): string {
	const ctx = recentContext?.trim();
	if (ctx) {
		return [
			"Recent conversation context (for disambiguating terms and references only; do NOT answer it):",
			ctx,
			"",
			"Draft prompt to tighten:",
			text,
			"",
			"Return ONLY the tightened prompt text:",
		].join("\n");
	}
	return `Draft prompt to tighten:\n${text}\n\nReturn ONLY the tightened prompt text:`;
}
