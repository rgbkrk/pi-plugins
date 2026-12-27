// Pure trigger-matching logic for `@` mentions and `/` slash commands inside a Wordgard document.
// Honors Pi Roam / Elanor's `ComposerSuggestionTrigger` rules (`position`: start | line-start | word-start | anywhere,
// `spaces`: false | number | true) and suppresses triggers inside `CodeBlock` or inline `Code` marks.

import type { ComposerSuggestionTrigger } from "@earendil-works/elanor-react";
import type { Leaf, Plot } from "wordgard/doc";
import { Code, CodeBlock, LineBreak, Paragraph } from "wordgard/types";
import { MentionLeaf } from "./schema.ts";

export type ActiveTriggerMatch = {
	/** The trigger's configured character (e.g. `"@"` or `"/"`). */
	readonly character: string;
	/** The text typed after the trigger up to the caret. */
	readonly query: string;
	/** Exact Wordgard document position of the trigger character. */
	readonly from: number;
	/** Exact Wordgard document position of the caret. */
	readonly to: number;
};

/** Full-width equivalent of an ASCII trigger character (e.g. `＠` for `@`, `／` for `/`). */
function fullWidthOf(ch: string): string | null {
	if (ch.length !== 1) return null;
	const code = ch.charCodeAt(0);
	if (code >= 0x21 && code <= 0x7e) return String.fromCharCode(code + 0xfee0);
	return null;
}

/** Characters that may precede a `word-start` trigger besides whitespace or a MentionLeaf. */
const WORD_START_BEFORE = /[\s([{"',;!?]/;

/**
 * Inspects `doc` at empty caret position `caretPos` and returns the closest matching suggestion trigger (if any).
 * Returns `null` when inside a `CodeBlock`, inside inline `Code`, or when no trigger matches.
 */
export function findActiveTrigger(
	doc: Plot.Doc,
	caretPos: number,
	triggers: readonly ComposerSuggestionTrigger[],
): ActiveTriggerMatch | null {
	if (triggers.length === 0 || caretPos < 1 || caretPos > doc.length) return null;

	const resolved = doc.resolve(caretPos);
	if (resolved.depth < 1) return null;

	// Never trigger inside a CodeBlock.
	for (let d = resolved.depth; d > 0; d -= 1) {
		if (resolved.parentAt(d).node.type === CodeBlock.type) return null;
	}

	const enclosing = resolved.parentAt(resolved.depth);
	if (enclosing.node.type !== Paragraph.type) return null;

	const paraInnerStart = enclosing.before + 1;
	if (caretPos <= paraInnerStart) return null;

	// Walk the paragraph's content up to `caretPos`, tracking the last contiguous text run since any MentionLeaf or LineBreak.
	let runText = "";
	let runStart = paraInnerStart;
	let precededBy: "doc-start" | "line-start" | "chip" = enclosing.before === 0 ? "doc-start" : "line-start";
	let caretInCode = false;

	let cursor = paraInnerStart;
	for (const child of enclosing.node.content) {
		const childStart = cursor;
		const childEnd = cursor + child.length;
		cursor = childEnd;

		if (childStart >= caretPos) break;

		if (child.type === LineBreak.type) {
			runText = "";
			runStart = childEnd;
			precededBy = "line-start";
			continue;
		}
		if (child.type === MentionLeaf) {
			runText = "";
			runStart = childEnd;
			precededBy = "chip";
			continue;
		}
		if (child.isText) {
			const text = (child as Leaf<string>).param;
			const take = Math.min(text.length, caretPos - childStart);
			if (childEnd >= caretPos && Code.isInSet(child.marks)) {
				caretInCode = true;
			}
			runText += text.slice(0, take);
		}
	}

	if (caretInCode || runText.length === 0) return null;

	let best: ActiveTriggerMatch | null = null;

	for (const trig of triggers) {
		const ch = trig.character;
		if (!ch) continue;
		const fw = fullWidthOf(ch);
		const position = trig.position ?? "word-start";
		const maxSpaces =
			trig.spaces === true ? Number.POSITIVE_INFINITY : typeof trig.spaces === "number" ? trig.spaces : 0;

		// Scan backward from end of `runText` for the nearest valid trigger occurrence.
		let spacesSeen = 0;
		for (let i = runText.length - 1; i >= 0; i -= 1) {
			const c = runText[i]!;
			const isMatch = c === ch || (fw !== null && c === fw);

			if (isMatch) {
				const query = runText.slice(i + 1);
				// Never allow double spaces in a query.
				if (!query.includes("  ")) {
					const beforeChar = i > 0 ? runText[i - 1]! : null;
					const validPos =
						position === "anywhere"
							? true
							: position === "start"
								? i === 0 && precededBy === "doc-start"
								: position === "line-start"
									? i === 0 && (precededBy === "doc-start" || precededBy === "line-start")
									: // "word-start"
										i === 0
										? true
										: beforeChar !== null && WORD_START_BEFORE.test(beforeChar);

					if (validPos) {
						const from = runStart + i;
						if (best === null || from > best.from) {
							best = { character: ch, query, from, to: caretPos };
						}
						break;
					}
				}
			}

			if (c === " ") {
				spacesSeen += 1;
				if (spacesSeen > maxSpaces) break;
			} else if (/\s/.test(c)) {
				break;
			}
		}
	}

	return best;
}
