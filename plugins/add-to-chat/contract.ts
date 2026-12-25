// The Add to chat plugin's shared contract: the annotation mention type and its formatting helpers.

import { obj, type Static, str } from "@earendil-works/pi-roam/v1";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { addToChatPlugin } from "./plugin.ts";

/** Maximum length of the quoted selection or the user's note carried by one annotation. */
export const ANNOTATION_TEXT_MAX = 4_000;

/** The data an annotation mention carries: the selected passage and the reader's inline reply, question, or note. */
export const AnnotationSubject = obj({
	quote: str({ min: 1, max: ANNOTATION_TEXT_MAX }),
	note: str({ max: ANNOTATION_TEXT_MAX }),
});

/** The data an annotation mention carries (see `AnnotationSubject`). */
export type AnnotationSubject = Static<typeof AnnotationSubject>;

/** Mention type for an inline annotation on an assistant message selection. */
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

/** Concise label carried by the mention chip and said text (`@<label>`). */
export function formatAnnotationLabel(quote: string, note: string): string {
	const cleanQuote = truncate(singleLine(quote), 44);
	const cleanNote = singleLine(note);
	if (cleanNote === "") return `“${cleanQuote}”`;
	return `“${truncate(singleLine(quote), 28)}” — ${truncate(cleanNote, 48)}`;
}

/** Plain Markdown representation of an annotation (used for drag/copy and agent expansion). */
export function formatAnnotationExpansion(subject: AnnotationSubject): string {
	const quoted = subject.quote
		.trim()
		.split("\n")
		.map((line) => `> ${line}`)
		.join("\n");
	const note = subject.note.trim();
	if (note === "") {
		return `Selected from assistant message:\n${quoted}`;
	}
	return `Selected from assistant message:\n${quoted}\n\nAnnotation:\n${note}`;
}
