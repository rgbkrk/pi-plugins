// Wordgard schema, custom nodes/marks, tracked dictation spans, exact-span polish shimmer decoration,
// and Markdown + SendPart[] serializer for Pi Roam's Rich Composer.

import type { JsonValue } from "@earendil-works/pi-roam/v1";
import type { MentionPart, MentionTypeName } from "@earendil-works/pi-roam/v1/mentions";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { Elt, Leaf, Mark, type Node as WGNode, type Plot } from "wordgard/doc";
import { Decoration } from "wordgard/editor";
import {
	blockDoc,
	blockquote,
	bulletList,
	code,
	codeBlock,
	emphasis,
	lineBreak,
	link,
	orderedList,
	paragraph,
	strikethrough,
	strong,
} from "wordgard/schema";
import { GardState, Transaction } from "wordgard/state";
import {
	Blockquote,
	BulletList,
	Code,
	CodeBlock,
	Emphasis,
	LineBreak,
	Link,
	ListItem,
	OrderedList,
	Paragraph,
	Strikethrough,
	Strong,
} from "wordgard/types";

/** Data stored on an inline mention/annotation/file leaf inside the Wordgard document. */
export type MentionLeafValue = {
	readonly id: string;
	readonly type: MentionTypeName;
	readonly subject: JsonValue;
	readonly label: string;
};

/**
 * Editable mark for voice-dictated text: `inclusive: false` so typing manually after a dictated span immediately
 * returns to normal unformatted text. Serialized as `<transcript>…</transcript>` on Send.
 */
export const DictatedMark = Mark.define("Dictated", {
	rank: 35,
	inclusive: false,
	shape: {
		element: "span",
		attributes: { "data-wg-dictated": "" },
	},
});

/** Short display label for a mention chip inside the composer. */
function chipDisplayLabel(value: MentionLeafValue): string {
	const raw = value.label.replace(/\s+/g, " ").trim();
	const trimmed = raw.length > 48 ? `${raw.slice(0, 47)}…` : raw;
	if (value.type === "rgbkrk.page-annotate.notes") return `✎ ${trimmed}`;
	if (value.type === "rgbkrk.add-to-chat.annotation") return `❝ ${trimmed}`;
	if (value.type === "pi.files.file") return `📎 ${trimmed}`;
	return `@${trimmed}`;
}

/** Inline atomic leaf rendering a Pi Roam mention chip (`@file`, `add-to-chat` annotation, `page-annotate`, etc.). */
export const MentionLeaf = Leaf.Type.define<MentionLeafValue>("MentionChip", {
	inline: true,
	toText: (node) => `@${node.param.label}`,
	shape: {
		structure: (value) =>
			Elt.mk(
				"span",
				{
					"data-wg-mention": value.type,
					"data-wg-mention-id": value.id,
					contenteditable: "false",
					title: value.label,
				},
				[chipDisplayLabel(value)],
			),
	},
});

/** Effect to highlight/wobble an exact polished range `[from, to]` (or `null` to clear). */
export const setFlashRange = Transaction.Effect.define<{ readonly from: number; readonly to: number } | null>();

/** State field holding the active polish shimmer range, mapped through concurrent user edits. */
export const flashRangeField = GardState.Field.define<{ readonly from: number; readonly to: number } | null>({
	create: () => null,
	update(value, tr) {
		let next = value;
		if (next !== null && !tr.changes.empty) {
			const from = tr.changes.mapPos(next.from, 1);
			const to = tr.changes.mapPos(next.to, -1);
			next = from < to ? { from, to } : null;
		}
		for (const effect of tr.effects) {
			if (effect.is(setFlashRange)) {
				next = effect.value;
			}
		}
		return next;
	},
});

/** Decoration source that wraps the active flash range in `<span data-wg-polished="">`. */
export const flashDecoration = Decoration.Range.source.of((state) => {
	const range = state.field(flashRangeField);
	if (range === null || range.from >= range.to) return Decoration.Range.none;
	const docLen = state.doc.length;
	const from = Math.max(0, Math.min(docLen, range.from));
	const to = Math.max(from, Math.min(docLen, range.to));
	if (from >= to) return Decoration.Range.none;
	return Decoration.Range.set([
		[
			Decoration.Range.wrapper("span", {
				attributes: { "data-wg-polished": "" },
			}),
			from,
			to,
		],
	]);
});

/** Effect to register, update, or remove a tracked dictation span `{ id, from, to }` in the Wordgard state. */
export const trackSpanEffect = Transaction.Effect.define<
	| { readonly kind: "set"; readonly id: string; readonly from: number; readonly to: number }
	| { readonly kind: "clear"; readonly id: string }
	| { readonly kind: "clearAll" }
>();

/** State field tracking active dictation spans, automatically mapped through user edits anywhere in the document! */
export const trackedSpansField = GardState.Field.define<ReadonlyMap<string, { readonly from: number; readonly to: number }>>({
	create: () => new Map(),
	update(value, tr) {
		let next = value;
		if (next.size > 0 && !tr.changes.empty) {
			const mapped = new Map<string, { readonly from: number; readonly to: number }>();
			for (const [id, span] of next) {
				const from = tr.changes.mapPos(span.from, 1);
				const to = tr.changes.mapPos(span.to, -1);
				if (from <= to) mapped.set(id, { from, to });
			}
			next = mapped;
		}
		for (const effect of tr.effects) {
			if (effect.is(trackSpanEffect)) {
				if (effect.value.kind === "clearAll") {
					next = new Map();
				} else if (effect.value.kind === "clear") {
					if (next.has(effect.value.id)) {
						const copy = new Map(next);
						copy.delete(effect.value.id);
						next = copy;
					}
				} else {
					const copy = new Map(next);
					copy.set(effect.value.id, { from: effect.value.from, to: effect.value.to });
					next = copy;
				}
			}
		}
		return next;
	},
});

/** Full Wordgard schema + extension bundle for the Rich Composer. */
export function composerSchemaExtensions(): GardState.Extension[] {
	return [
		blockDoc(),
		paragraph(),
		lineBreak(),
		strong(),
		emphasis(),
		strikethrough(),
		code(),
		link(),
		codeBlock(),
		bulletList(),
		orderedList(),
		blockquote(),
		GardState.schemaElement.of(DictatedMark),
		GardState.schemaElement.of(MentionLeaf),
		flashRangeField,
		flashDecoration,
		trackedSpansField,
	];
}

/** Extracts plain text in `[from, to]` of a Wordgard document. */
export function textBetween(doc: Plot.Doc, from: number, to: number): string {
	if (from >= to) return "";
	let out = "";
	doc.iterate(from, to, (node, pos) => {
		if (node.isText) {
			const text = (node as Leaf<string>).param;
			const start = Math.max(0, from - pos);
			const end = Math.min(text.length, to - pos);
			if (end > start) out += text.slice(start, end);
		}
		return undefined;
	});
	return out;
}

/** Whether the Wordgard document has no non-whitespace text and no mention chips. */
export function isDocEmpty(doc: Plot.Doc): boolean {
	let hasContent = false;
	doc.iterate(0, doc.length, (node) => {
		if (hasContent) return false;
		if (node.type === MentionLeaf) {
			hasContent = true;
			return false;
		}
		if (node.isText && (node as Leaf<string>).param.trim() !== "") {
			hasContent = true;
			return false;
		}
		return undefined;
	});
	return !hasContent;
}

/**
 * Serializes a Wordgard document into Pi Roam `SendPart[]` (Markdown strings + `MentionPart` objects in order).
 * Contiguous `DictatedMark` runs are wrapped in `<transcript>…</transcript>` automatically on send.
 */
export function docToSendParts(doc: Plot.Doc): SendPart[] {
	const parts: SendPart[] = [];
	let buf = "";

	const pushText = (text: string) => {
		buf += text;
	};
	const flushText = () => {
		if (buf !== "") {
			parts.push(buf);
			buf = "";
		}
	};

	const serializeInline = (parent: Plot) => {
		let inDictated = false;
		const closeDictated = () => {
			if (inDictated) {
				pushText("</transcript>");
				inDictated = false;
			}
		};

		for (const child of parent.content) {
			if (child.type === MentionLeaf) {
				closeDictated();
				flushText();
				const v = (child as Leaf<MentionLeafValue>).param;
				const mention: MentionPart = {
					kind: "mention",
					type: v.type,
					subject: v.subject,
					label: v.label,
				};
				parts.push(mention);
				continue;
			}
			if (child.type === LineBreak) {
				pushText("\n");
				continue;
			}
			if (child.isText) {
				const marks = child.marks;
				const isDict = DictatedMark.isInSet(marks);
				if (isDict && !inDictated) {
					pushText("<transcript>");
					inDictated = true;
				} else if (!isDict && inDictated) {
					closeDictated();
				}

				let chunk = (child as Leaf<string>).param;
				const hasCode = Code.isInSet(marks);
				const hasStrong = Strong.isInSet(marks);
				const hasEm = Emphasis.isInSet(marks);
				const hasStrike = Strikethrough.isInSet(marks);
				const linkMark = marks.find((m) => m.type === Link) as { param?: { href?: string } } | undefined;
				if (hasCode) chunk = `\`${chunk}\``;
				if (hasStrong) chunk = `**${chunk}**`;
				if (hasEm) chunk = `*${chunk}*`;
				if (hasStrike) chunk = `~~${chunk}~~`;
				if (linkMark && typeof linkMark.param?.href === "string" && linkMark.param.href !== "") {
					chunk = `[${chunk}](${linkMark.param.href})`;
				}
				pushText(chunk);
			}
		}
		closeDictated();
	};

	const serializeBlock = (node: WGNode, listPrefix?: string) => {
		if (node.type === Paragraph) {
			if (listPrefix) pushText(listPrefix);
			serializeInline(node as Plot);
			return;
		}
		if (node.type === CodeBlock) {
			const lang = typeof (node as Plot).param === "string" ? ((node as Plot).param as string) : "";
			pushText(`\`\`\`${lang}\n${(node as Plot).textContent()}\n\`\`\``);
			return;
		}
		if (node.type === Blockquote) {
			const innerParts = docToSendParts(node as unknown as Plot.Doc);
			const text = innerParts
				.map((p) => (typeof p === "string" ? p : `@${p.label}`))
				.join("")
				.split("\n")
				.map((line) => (line === "" ? ">" : `> ${line}`))
				.join("\n");
			pushText(text);
			return;
		}
		if (node.type === BulletList || node.type === OrderedList) {
			const ordered = node.type === OrderedList;
			const children = (node as Plot).content;
			for (let i = 0; i < children.length; i += 1) {
				if (i > 0) pushText("\n");
				const item = children[i] as Plot;
				const prefix = ordered ? `${i + 1}. ` : "- ";
				if (item.type === ListItem) {
					const itemChildren = item.content;
					for (let j = 0; j < itemChildren.length; j += 1) {
						if (j > 0) pushText("\n  ");
						serializeBlock(itemChildren[j]!, j === 0 ? prefix : undefined);
					}
				} else {
					pushText(prefix);
					serializeInline(item);
				}
			}
			return;
		}
		// Fallback for any other block plot
		if ("content" in node) {
			serializeInline(node as Plot);
		}
	};

	const blocks = doc.content;
	for (let i = 0; i < blocks.length; i += 1) {
		if (i > 0) pushText("\n\n");
		serializeBlock(blocks[i]!);
	}
	flushText();
	return parts;
}
