// Wordgard schema, custom nodes/marks, tracked dictation spans, exact-span polish shimmer decoration,
// and Markdown + SendPart[] serializer for Pi Roam's Rich Composer.

import type { JsonValue } from "@earendil-works/pi-roam/v1";
import type { MentionPart, MentionTypeName } from "@earendil-works/pi-roam/v1/mentions";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { Elt, Leaf, Mark, type Node as WGNode, type Plot } from "wordgard/doc";
import { Decoration, InputRule, Widget } from "wordgard/editor";
import {
	CSS,
	Go,
	HTML,
	highlightCode,
	JavaScript,
	JSON as JSONLang,
	Python,
	Rust,
	SQL,
	Shell,
	TypeScript,
	YAML,
} from "wordgard/highlight-code";
import {
	blockDoc,
	blockquote,
	bulletList,
	code,
	codeBlock,
	codeBlockLanguage,
	emphasis,
	lineBreak,
	link,
	orderedList,
	paragraph,
	strikethrough,
	strong,
} from "wordgard/schema";
import { GardSelection, GardState, Transaction } from "wordgard/state";
import {
	Blockquote,
	BulletList,
	Code,
	CodeBlock,
	CodeBlockLanguage,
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
	toText: (node) => `@${(node.param as MentionLeafValue).label}`,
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

export type TextRange = { readonly from: number; readonly to: number };

/** Effect to highlight/wobble one or more exact changed ranges `[from, to]` (or `[]` to clear). */
export const setFlashRanges = Transaction.Effect.define<readonly TextRange[]>();

/** State field holding active polish diff highlight ranges, mapped through concurrent user edits. */
export const flashRangesField = GardState.Field.define<readonly TextRange[]>({
	create: () => [],
	update(value, tr) {
		let next = value;
		if (next.length > 0 && !tr.changes.empty) {
			next = next
				.map((r) => ({
					from: tr.changes.mapPos(r.from, 1),
					to: tr.changes.mapPos(r.to, -1),
				}))
				.filter((r) => r.from < r.to);
		}
		for (const effect of tr.effects) {
			if (effect.is(setFlashRanges)) {
				next = effect.value;
			}
		}
		return next;
	},
});

/** Decoration source that wraps each changed polish range in `<span data-wg-polished="">`. */
export const flashDecoration = Decoration.Range.source.of((state) => {
	const ranges = state.field(flashRangesField);
	if (ranges.length === 0) return Decoration.Range.none;
	const docLen = state.doc.length;
	const entries: [Decoration.Range, number, number][] = [];
	for (const r of ranges) {
		const from = Math.max(0, Math.min(docLen, r.from));
		const to = Math.max(from, Math.min(docLen, r.to));
		if (from < to) {
			entries.push([
				Decoration.Range.wrapper("span", {
					attributes: { "data-wg-polished": "" },
				}),
				from,
				to,
			]);
		}
	}
	return entries.length === 0 ? Decoration.Range.none : Decoration.Range.set(entries);
});

type WordToken = { readonly text: string; readonly start: number; readonly end: number };

function tokenizeWords(text: string): WordToken[] {
	const tokens: WordToken[] = [];
	const re = /(\s+|[^\s]+)/g;
	let match: RegExpExecArray | null = re.exec(text);
	while (match !== null) {
		tokens.push({ text: match[0], start: match.index, end: match.index + match[0].length });
		match = re.exec(text);
	}
	return tokens;
}

/**
 * Computes word-level diff ranges in `newText` (offset by `baseOffset`) for words that were added or changed
 * compared to `oldText`, merging adjacent changed tokens into clean spans for git-diff style polish highlights.
 */
export function diffChangedRanges(oldText: string, newText: string, baseOffset: number): TextRange[] {
	if (oldText === newText || newText === "") return [];
	const a = tokenizeWords(oldText);
	const b = tokenizeWords(newText);

	// Strip identical prefix and suffix tokens first so rolling checkpoints on long recordings stay tiny & O(changed).
	let prefix = 0;
	while (prefix < a.length && prefix < b.length && a[prefix]!.text === b[prefix]!.text) {
		prefix += 1;
	}
	let aEnd = a.length;
	let bEnd = b.length;
	while (aEnd > prefix && bEnd > prefix && a[aEnd - 1]!.text === b[bEnd - 1]!.text) {
		aEnd -= 1;
		bEnd -= 1;
	}

	const aMid = a.slice(prefix, aEnd);
	const bMid = b.slice(prefix, bEnd);
	if (bMid.length === 0) return [];

	const m = aMid.length;
	const n = bMid.length;
	if (m * n > 250_000) {
		return [{ from: baseOffset + bMid[0]!.start, to: baseOffset + bMid[n - 1]!.end }];
	}

	const dp = new Uint16Array((m + 1) * (n + 1));
	for (let i = m - 1; i >= 0; i -= 1) {
		for (let j = n - 1; j >= 0; j -= 1) {
			if (aMid[i]!.text === bMid[j]!.text) {
				dp[i * (n + 1) + j] = dp[(i + 1) * (n + 1) + (j + 1)]! + 1;
			} else {
				const down = dp[(i + 1) * (n + 1) + j]!;
				const right = dp[i * (n + 1) + (j + 1)]!;
				dp[i * (n + 1) + j] = down >= right ? down : right;
			}
		}
	}

	const changed: boolean[] = new Array(n).fill(true);
	let i = 0;
	let j = 0;
	while (i < m && j < n) {
		if (aMid[i]!.text === bMid[j]!.text) {
			changed[j] = false;
			i += 1;
			j += 1;
		} else if (dp[(i + 1) * (n + 1) + j]! >= dp[i * (n + 1) + (j + 1)]!) {
			i += 1;
		} else {
			j += 1;
		}
	}

	// Merge contiguous changed non-whitespace tokens (bridging single spaces between two changed words).
	const ranges: TextRange[] = [];
	let curStart = -1;
	let curEnd = -1;
	for (let k = 0; k < n; k += 1) {
		const tok = bMid[k]!;
		const isSpace = /^\s+$/.test(tok.text);
		const mark = changed[k] && !isSpace;
		const bridgeSpace =
			isSpace && curStart !== -1 && k + 1 < n && changed[k + 1] && !/^\s+$/.test(bMid[k + 1]!.text);
		if (mark || bridgeSpace) {
			if (curStart === -1) curStart = tok.start;
			curEnd = tok.end;
		} else if (curStart !== -1) {
			ranges.push({ from: baseOffset + curStart, to: baseOffset + curEnd });
			curStart = -1;
			curEnd = -1;
		}
	}
	if (curStart !== -1) {
		ranges.push({ from: baseOffset + curStart, to: baseOffset + curEnd });
	}
	return ranges;
}

/** Effect to mark the exact text range currently being tightened by ⌘⇧R / ✨ (or `null` when done). */
export const setPendingRefineRange = Transaction.Effect.define<TextRange | null>();

/** State field holding the in-flight refine range, mapped through concurrent edits. */
export const pendingRefineField = GardState.Field.define<TextRange | null>({
	create: () => null,
	update(value, tr) {
		let next = value;
		if (next !== null && !tr.changes.empty) {
			const from = tr.changes.mapPos(next.from, 1);
			const to = tr.changes.mapPos(next.to, -1);
			next = from < to ? { from, to } : null;
		}
		for (const effect of tr.effects) {
			if (effect.is(setPendingRefineRange)) {
				next = effect.value;
			}
		}
		return next;
	},
});

/** Decoration source that wraps the in-flight refine range in `<span data-wg-refining="">`. */
export const pendingRefineDecoration = Decoration.Range.source.of((state) => {
	const r = state.field(pendingRefineField);
	if (r === null) return Decoration.Range.none;
	const docLen = state.doc.length;
	const from = Math.max(0, Math.min(docLen, r.from));
	const to = Math.max(from, Math.min(docLen, r.to));
	if (from >= to) return Decoration.Range.none;
	return Decoration.Range.set([
		[
			Decoration.Range.wrapper("span", {
				attributes: { "data-wg-refining": "" },
			}),
			from,
			to,
		],
	]);
});

/** Effect to display faint inline ghost-text completion at `{ pos, text }` (or `null` to clear). */
export const setGhostTextEffect = Transaction.Effect.define<{ readonly pos: number; readonly text: string } | null>();

/** State field holding the active inline ghost-text suggestion; clears automatically on any document edit or caret move. */
export const ghostTextField = GardState.Field.define<{ readonly pos: number; readonly text: string } | null>({
	create: () => null,
	update(value, tr) {
		// Wordgard reasserts the selection on a focus click, even when the caret hasn't moved.
		let next = tr.docChanged || !tr.newSelection.eqPos(tr.startState.selection) ? null : value;
		for (const effect of tr.effects) {
			if (effect.is(setGhostTextEffect)) next = effect.value;
		}
		return next;
	},
});

const ghostWidget = Widget.define<string>({
	render: (text) => {
		const span = document.createElement("span");
		span.setAttribute("data-wg-ghost", "");
		span.textContent = text;
		return span;
	},
});

/** Point decoration source rendering faint inline ghost text right at the caret. */
export const ghostTextDecoration = Decoration.Point.source.of((state) => {
	const ghost = state.field(ghostTextField);
	if (ghost === null || ghost.text === "") return Decoration.Point.none;
	const pos = Math.max(0, Math.min(state.doc.length, ghost.pos));
	return Decoration.Point.set([[Decoration.Point.widget(ghostWidget.of(ghost.text), { side: 1 }), pos]]);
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

/** Builds an inline Markdown input rule (e.g. `**bold**`, `` `code` ``, `*italic*`, `~~strike~~`) and clears stored marks after closing so typing continues in plain text. */
function markInputRule(expr: RegExp, mark: Mark<null>): InputRule {
	return InputRule.define({
		expr,
		apply: (_state, match) => {
			const inner = match[1];
			if (!inner || inner.text.trim() === "") return null;
			const full = match[0]!;
			const marks = mark.addToSet(Mark.none);
			return {
				changes: {
					from: full.from.pos,
					to: full.to.pos,
					insert: [Leaf.text(inner.text, marks)],
				},
				selection: GardSelection.Text.create({
					anchor: full.from.pos + inner.text.length,
					marks: Mark.none,
				}),
			};
		},
	});
}

/** Inline and fenced-code Markdown input rules for nteract-style typing feel. */
const markdownInputRules: readonly InputRule[] = [
	// **bold**
	markInputRule(/\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, Strong),
	// ~~strikethrough~~
	markInputRule(/~~([^~\s](?:[^~]*[^~\s])?)~~$/, Strikethrough),
	// `inline code` (negative lookbehind so `` or ``` never triggers inline code)
	markInputRule(/(?<!`)`([^`\n]+)`$/, Code),
	// *italic* (negative lookbehind so ** doesn't fire italic first)
	markInputRule(/(?<!\*)\*([^*\s](?:[^*]*[^*\s])?)\*$/, Emphasis),
	// ```lang + space at start of a paragraph -> syntax-highlighted CodeBlock (with trailing Paragraph if at doc end)
	InputRule.define({
		expr: /^```([a-zA-Z0-9_+-]*) $/,
		apply: (state, match) => {
			const full = match[0]!;
			const resolved = state.doc.resolve(full.from.pos);
			if (resolved.depth < 1) return null;
			const enclosing = resolved.parentAt(resolved.depth);
			if (enclosing.node.type !== Paragraph.type) return null;
			const lang = match[1]?.text.trim() ?? "";
			const blockMarks = lang ? CodeBlockLanguage.of(lang).addToSet(Mark.none) : Mark.none;
			const start = enclosing.before;
			const end = enclosing.after;
			const atDocEnd = end >= state.doc.length;
			const inserted = atDocEnd
				? [CodeBlock.withMarks(blockMarks).create([]), Paragraph.create([])]
				: [CodeBlock.withMarks(blockMarks).create([])];
			return {
				changes: { from: start, to: end, insert: inserted },
				selection: GardSelection.Text.create({ anchor: start + 1 }),
			};
		},
	}),
];

const HIGHLIGHT_LANGUAGES = [
	TypeScript,
	JavaScript,
	Python,
	Rust,
	Go,
	Shell,
	JSONLang,
	HTML,
	CSS,
	SQL,
	YAML,
] as const;

/** Full Wordgard schema + extension bundle for the Rich Composer. */
/**
 * Live decoration source that styles any `!command` paragraph as an inline terminal strip as soon as you type `!`:
 * wraps the leading `!` in `[data-wg-bang-sigil]` and the command text in `[data-wg-bang-cmd]`.
 */
export const bangDecoration = Decoration.Range.source.of((state) => {
	const entries: [Decoration.Range, number, number][] = [];
	let offset = 0;
	for (const block of state.doc.content) {
		const blockLen = block.length;
		if (block.type === Paragraph.type) {
			const plot = block as Plot;
			const text = plot.textContent();
			if (text.startsWith("!")) {
				let blocked = false;
				for (const child of plot.content) {
					if (child.type === MentionLeaf || child.type === LineBreak.type) {
						blocked = true;
						break;
					}
				}
				if (!blocked) {
					const innerFrom = offset + 1;
					const innerTo = offset + blockLen - 1;
					if (innerFrom < innerTo) {
						entries.push([
							Decoration.Range.wrapper("span", { attributes: { "data-wg-bang-sigil": "" } }),
							innerFrom,
							innerFrom + 1,
						]);
						if (innerFrom + 1 < innerTo) {
							entries.push([
								Decoration.Range.wrapper("span", { attributes: { "data-wg-bang-cmd": "" } }),
								innerFrom + 1,
								innerTo,
							]);
						}
					}
				}
			}
		}
		offset += blockLen;
	}
	return entries.length === 0 ? Decoration.Range.none : Decoration.Range.set(entries);
});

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
		codeBlockLanguage(),
		highlightCode({ languages: HIGHLIGHT_LANGUAGES }),
		bulletList(),
		orderedList(),
		blockquote(),
		...markdownInputRules.map((rule) => rule.extension),
		GardState.schemaElement.of(DictatedMark),
		GardState.schemaElement.of(MentionLeaf),
		flashRangesField,
		flashDecoration,
		pendingRefineField,
		pendingRefineDecoration,
		ghostTextField,
		ghostTextDecoration,
		bangDecoration,
		trackedSpansField,
	];
}

/** Whether `[from, to]` in `doc` contains a newline character or a `LineBreak` leaf. */
export function hasLineBreakBetween(doc: Plot.Doc, from: number, to: number): boolean {
	if (from >= to) return false;
	let found = false;
	doc.iterate(from, to, (node, pos) => {
		if (found) return false;
		if (node.type === LineBreak.type) {
			found = true;
			return false;
		}
		if (node.isText) {
			const text = (node as Leaf<string>).param;
			const start = Math.max(0, from - pos);
			const end = Math.min(text.length, to - pos);
			if (end > start && text.slice(start, end).includes("\n")) {
				found = true;
				return false;
			}
		}
		return undefined;
	});
	return found;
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
			if (child.type === LineBreak.type) {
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
				const linkMark = marks.find((m) => m.type === Link) as { value?: { href?: string } } | undefined;
				if (hasCode) chunk = `\`${chunk}\``;
				if (hasStrong) chunk = `**${chunk}**`;
				if (hasEm) chunk = `*${chunk}*`;
				if (hasStrike) chunk = `~~${chunk}~~`;
				if (linkMark && typeof linkMark.value?.href === "string" && linkMark.value.href !== "") {
					chunk = `[${chunk}](${linkMark.value.href})`;
				}
				pushText(chunk);
			}
		}
		closeDictated();
	};

	const serializeBlock = (node: WGNode, listPrefix?: string) => {
		if (node.type === Paragraph.type) {
			if (listPrefix) pushText(listPrefix);
			serializeInline(node as Plot);
			return;
		}
		if (node.type === CodeBlock.type) {
			const langMark = node.marks.find((m) => m.type === CodeBlockLanguage) as { value?: string } | undefined;
			const lang = typeof langMark?.value === "string" ? langMark.value : "";
			pushText(`\`\`\`${lang}\n${(node as Plot).textContent()}\n\`\`\``);
			return;
		}
		if (node.type === Blockquote.type) {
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
		if (node.type === BulletList.type || node.type === OrderedList) {
			const ordered = node.type === OrderedList;
			const children = (node as Plot).content;
			for (let i = 0; i < children.length; i += 1) {
				if (i > 0) pushText("\n");
				const item = children[i] as Plot;
				const prefix = ordered ? `${i + 1}. ` : "- ";
				if (item.type === ListItem.type) {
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
