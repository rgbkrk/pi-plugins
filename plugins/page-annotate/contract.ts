// The Page Annotate plugin's shared contract: structured UI annotation mention type and formatters.

import { arr, num, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { pageAnnotatePlugin } from "./plugin.ts";

/** Drawing shape kind for a UI annotation. */
export const AnnotationShapeKind = oneOf("box", "arrow", "pin", "draw");
export type AnnotationShapeKind = Static<typeof AnnotationShapeKind>;

/** One numbered annotation callout captured on the page. */
export const PageAnnotationItem = obj({
	number: num(),
	kind: AnnotationShapeKind,
	note: str({ max: 2_000 }),
	target: str({ max: 300 }),
});
export type PageAnnotationItem = Static<typeof PageAnnotationItem>;

/** Reference to the uploaded annotated screenshot paired with these notes. */
export const PageAnnotationScreenshot = obj({
	machine: str(),
	path: str(),
});

/** Structured notes (and optional paired annotated screenshot) captured on the page. */
export const PageAnnotationsSubject = obj({
	items: arr(PageAnnotationItem),
	summary: str({ max: 1_000 }),
	screenshot: opt(PageAnnotationScreenshot),
});
export type PageAnnotationsSubject = Static<typeof PageAnnotationsSubject>;

/** Mention type carrying the numbered UI feedback notes alongside the attached screenshot. */
export const PageAnnotationsMention = defineMentionType(pageAnnotatePlugin.id("notes"), PageAnnotationsSubject);

/** High-contrast annotation ink (used in both SVG overlay and composited PNG screenshot). */
export const ANNOTATION_INK = {
	stroke: "#e11d48",
	fill: "rgba(225, 29, 72, 0.12)",
} as const;

/** Concise chip label shown in the composer and sent transcript. */
export function formatPageAnnotationsLabel(items: readonly PageAnnotationItem[]): string {
	if (items.length === 0) return "Page annotation";
	if (items.length === 1) {
		const note = items[0]!.note.replace(/\s+/g, " ").trim();
		if (note !== "") {
			const preview = note.length > 44 ? `${note.slice(0, 43)}…` : note;
			return `Page annotation — ${preview}`;
		}
		return "1 page annotation";
	}
	return `${items.length} page annotations`;
}

/** Structured text expanded for the agent alongside the attached annotated PNG screenshot. */
export function formatPageAnnotationsExpansion(subject: PageAnnotationsSubject): string {
	const lines: string[] = ["In-app page annotations (numbers match the badges on the attached screenshot):"];
	for (const item of subject.items) {
		const noteText = item.note.trim() || "(no comment)";
		const targetPart = item.target.trim() ? ` [UI element: ${item.target.trim()}]` : "";
		lines.push(`${item.number}. ${noteText}${targetPart}`);
	}
	if (subject.summary.trim() !== "") {
		lines.push("", `Context: ${subject.summary.trim()}`);
	}
	return lines.join("\n");
}
