// The Add to chat plugin's shared contract: the contextual annotation mention type and its formatting helpers.

import { int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { addToChatPlugin } from "./plugin.ts";

/** Maximum length of the quoted selection or the user's note carried by one annotation. */
export const ANNOTATION_TEXT_MAX = 4_000;

/** Optional structural context captured when selecting inside a code block or tool-call output card. */
export const AnnotationSource = oneOf("answer", "code", "tool");
export type AnnotationSource = Static<typeof AnnotationSource>;

/** The data an annotation mention carries: selected passage, note, and optional code/tool context. */
export const AnnotationSubject = obj({
	quote: str({ min: 1, max: ANNOTATION_TEXT_MAX }),
	note: str({ max: ANNOTATION_TEXT_MAX }),
	source: opt(AnnotationSource),
	language: opt(str({ max: 48 })),
	lineStart: opt(int()),
	lineEnd: opt(int()),
	tool: opt(str({ max: 120 })),
	filePath: opt(str({ max: 400 })),
});

/** The data an annotation mention carries (see `AnnotationSubject`). */
export type AnnotationSubject = Static<typeof AnnotationSubject>;

/** Mention type for an inline annotation on an assistant message, code block, or tool output selection. */
export const AnnotationMention = defineMentionType(addToChatPlugin.id("annotation"), AnnotationSubject);

/** Collapses runs of whitespace into single spaces for one-line chip previews. */
export function singleLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/** Cuts `text` to at most `max` UTF-16 code units, never splitting a surrogate pair. */
export function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	const cutAt = Math.max(1, max - 1);
	const code = text.charCodeAt(cutAt);
	const safe = code >= 0xdc00 && code <= 0xdfff ? cutAt - 1 : cutAt;
	return `${text.slice(0, safe)}…`;
}

/** Builds a short human-readable context badge (e.g. `ts:12-16`, `bash`, `schema.ts:4-8`). */
export function formatContextBadge(
	ctx: Pick<AnnotationSubject, "source" | "language" | "lineStart" | "lineEnd" | "tool" | "filePath">,
): string {
	const parts: string[] = [];
	if (ctx.filePath) {
		const base = ctx.filePath.split("/").pop() || ctx.filePath;
		parts.push(base);
	} else if (ctx.tool) {
		parts.push(ctx.tool);
	} else if (ctx.language) {
		parts.push(ctx.language);
	} else if (ctx.source === "code") {
		parts.push("code");
	}
	if (ctx.lineStart !== undefined) {
		const lines =
			ctx.lineEnd !== undefined && ctx.lineEnd !== ctx.lineStart
				? `L${ctx.lineStart}-${ctx.lineEnd}`
				: `L${ctx.lineStart}`;
		if (parts.length > 0) parts[0] = `${parts[0]}:${lines}`;
		else parts.push(lines);
	}
	return parts.join(" · ");
}

/** Concise label carried by the mention chip and said text (`@<label>`). */
export function formatAnnotationLabel(
	quote: string,
	note: string,
	ctx?: Pick<AnnotationSubject, "source" | "language" | "lineStart" | "lineEnd" | "tool" | "filePath">,
): string {
	const badge = ctx ? formatContextBadge(ctx) : "";
	const prefix = badge ? `[${badge}] ` : "";
	const cleanQuote = truncate(singleLine(quote), badge ? 30 : 44);
	const cleanNote = singleLine(note);
	if (cleanNote === "") return `${prefix}“${cleanQuote}”`;
	return `${prefix}“${truncate(singleLine(quote), badge ? 22 : 28)}” — ${truncate(cleanNote, 44)}`;
}

/** Plain Markdown representation of an annotation (used for drag/copy and agent expansion). */
export function formatAnnotationExpansion(subject: AnnotationSubject): string {
	const note = subject.note.trim();
	const isCode = subject.source === "code" || subject.language !== undefined;
	const isTool = subject.source === "tool" || subject.tool !== undefined;

	const meta: string[] = [];
	if (subject.tool) meta.push(`tool: ${subject.tool}`);
	if (subject.filePath) meta.push(`file: ${subject.filePath}`);
	if (subject.language) meta.push(`language: ${subject.language}`);
	if (subject.lineStart !== undefined) {
		meta.push(
			subject.lineEnd !== undefined && subject.lineEnd !== subject.lineStart
				? `lines ${subject.lineStart}-${subject.lineEnd}`
				: `line ${subject.lineStart}`,
		);
	}

	const header = isTool
		? `Selected from tool output${meta.length > 0 ? ` (${meta.join(", ")})` : ""}:`
		: isCode
			? `Selected from code block${meta.length > 0 ? ` (${meta.join(", ")})` : ""}:`
			: "Selected from assistant message:";

	const body =
		isCode || isTool
			? `\`\`\`${subject.language ?? ""}\n${subject.quote.trim()}\n\`\`\``
			: subject.quote
					.trim()
					.split("\n")
					.map((line) => `> ${line}`)
					.join("\n");

	if (note === "") {
		return `${header}\n${body}`;
	}
	return `${header}\n${body}\n\nAnnotation:\n${note}`;
}
