// The composer's `!` shell-command lines (`!pwd`): pure document helpers shared by the Enter keybinding and
// submit (⌘Enter and the Send button). No React; kept apart so tests drive them in Node.

import type { Plot } from "wordgard/doc";
import { LineBreak, Paragraph } from "wordgard/types";
import { MentionLeaf } from "./schema.ts";

/** A `!command` line under the caret: a single-line paragraph whose text starts with `!`. */
export type BangLine =
	| { readonly kind: "command"; readonly command: string; readonly after: number }
	| { readonly kind: "blocked" };

/**
 * Whether the empty selection sits in a bang line, and which: a paragraph whose text starts with `!`, one line
 * (no chips, no soft breaks), with a non-empty command after the `!`. Anything else is not a bang line.
 */
export function bangLineAt(doc: Plot.Doc, head: number): BangLine | null {
	const resolved = doc.resolve(head);
	for (let depth = resolved.depth; depth > 0; depth -= 1) {
		const enclosing = resolved.parentAt(depth);
		if (enclosing.node.type !== Paragraph.type) continue;
		const text = (enclosing.node as Plot).textContent();
		if (!text.startsWith("!")) return null;
		let inlineBlock = false;
		doc.iterate(enclosing.before, enclosing.after, (node) => {
			if (node.type === MentionLeaf || node.type === LineBreak.type) {
				inlineBlock = true;
				return false;
			}
			return undefined;
		});
		if (inlineBlock) return { kind: "blocked" };
		const command = text.slice(1).trim();
		if (command === "") return null;
		return { kind: "command", command, after: enclosing.after };
	}
	return null;
}


/**
 * Whether the whole draft is one `!command` line: the submit gesture then runs the command locally instead of
 * sending it to the model. Once the output block exists the draft is no longer a bare command, so the next
 * submit sends everything.
 */
export function bangOnlyDoc(doc: Plot.Doc): { readonly command: string; readonly after: number } | null {
	const blocks = doc.content;
	if (blocks.length !== 1) return null;
	const child = blocks[0]!;
	if (child.type !== Paragraph.type) return null;
	let inlineBlock = false;
	for (const node of (child as Plot).content) {
		if (node.type === MentionLeaf || node.type === LineBreak.type) inlineBlock = true;
	}
	if (inlineBlock) return null;
	const text = (child as Plot).textContent();
	if (!text.startsWith("!")) return null;
	const command = text.slice(1).trim();
	if (command === "") return null;
	return { command, after: doc.length };
}

