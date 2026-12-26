import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ComposerSuggestionTrigger } from "@earendil-works/elanor-react";
import { Leaf, Mark } from "wordgard/doc";
import { GardState } from "wordgard/state";
import { Code, CodeBlock, CodeBlockLanguage, LineBreak, Paragraph } from "wordgard/types";
import { composerSchemaExtensions, MentionLeaf } from "../schema.ts";
import { findActiveTrigger } from "../trigger-match.ts";

const MENTION_TRIG: ComposerSuggestionTrigger = { character: "@", position: "word-start", spaces: false };
const SLASH_START_TRIG: ComposerSuggestionTrigger = { character: "/", position: "start", spaces: false };
const SLASH_LINE_TRIG: ComposerSuggestionTrigger = { character: "/", position: "line-start", spaces: false };
const SPACED_MENTION: ComposerSuggestionTrigger = { character: "@", position: "word-start", spaces: 1 };

function stateWith(blocks: Parameters<GardState["schema"]["doc"]>[0]): GardState {
	const base = GardState.create({ config: composerSchemaExtensions() });
	const doc = base.schema.doc(blocks);
	return base.update({ changes: { from: 0, to: base.doc.length, insert: doc.content } }).state;
}

describe("Wordgard suggestion trigger matching", () => {
	it("matches @ at document start, after whitespace, after opening punctuation, and full-width ＠", () => {
		const s1 = stateWith([Paragraph.create([Leaf.text("@read")])]);
		assert.deepEqual(findActiveTrigger(s1.doc, 6, [MENTION_TRIG]), {
			character: "@",
			query: "read",
			from: 1,
			to: 6,
		});

		const s2 = stateWith([Paragraph.create([Leaf.text("check @schema")])]);
		assert.deepEqual(findActiveTrigger(s2.doc, 14, [MENTION_TRIG]), {
			character: "@",
			query: "schema",
			from: 7,
			to: 14,
		});

		const s3 = stateWith([Paragraph.create([Leaf.text("see (@web")])]);
		assert.deepEqual(findActiveTrigger(s3.doc, 10, [MENTION_TRIG]), {
			character: "@",
			query: "web",
			from: 6,
			to: 10,
		});

		const s4 = stateWith([Paragraph.create([Leaf.text("＠kyle")])]);
		assert.deepEqual(findActiveTrigger(s4.doc, 6, [MENTION_TRIG]), {
			character: "@",
			query: "kyle",
			from: 1,
			to: 6,
		});
	});

	it("does not trigger @ mid-word (like email addresses)", () => {
		const s = stateWith([Paragraph.create([Leaf.text("email foo@bar")])]);
		assert.equal(findActiveTrigger(s.doc, 14, [MENTION_TRIG]), null);
	});

	it("triggers @ immediately after a MentionLeaf chip", () => {
		const chip = MentionLeaf.of({
			id: "m1",
			type: "pi.files.file" as never,
			subject: { path: "a.ts" },
			label: "a.ts",
		});
		const s = stateWith([Paragraph.create([chip, Leaf.text("@b")])]);
		// pos 1 = chip (len 1), pos 2 = '@', pos 3 = 'b', caret = 4
		assert.deepEqual(findActiveTrigger(s.doc, 4, [MENTION_TRIG]), {
			character: "@",
			query: "b",
			from: 2,
			to: 4,
		});
	});

	it("honors start vs line-start positions for / slash commands", () => {
		const s1 = stateWith([Paragraph.create([Leaf.text("/comp")])]);
		assert.deepEqual(findActiveTrigger(s1.doc, 6, [SLASH_START_TRIG]), {
			character: "/",
			query: "comp",
			from: 1,
			to: 6,
		});

		// Mid-sentence slash must not trigger `start` or `line-start`
		const s2 = stateWith([Paragraph.create([Leaf.text("path /comp")])]);
		assert.equal(findActiveTrigger(s2.doc, 11, [SLASH_START_TRIG]), null);
		assert.equal(findActiveTrigger(s2.doc, 11, [SLASH_LINE_TRIG]), null);

		// After Shift+Enter LineBreak: `line-start` triggers, `start` does not
		const s3 = stateWith([Paragraph.create([Leaf.text("hi"), LineBreak, Leaf.text("/comp")])]);
		const endCaret = s3.doc.length - 1;
		assert.equal(findActiveTrigger(s3.doc, endCaret, [SLASH_START_TRIG]), null);
		assert.deepEqual(findActiveTrigger(s3.doc, endCaret, [SLASH_LINE_TRIG]), {
			character: "/",
			query: "comp",
			from: endCaret - 5,
			to: endCaret,
		});
	});

	it("honors spaces option (false vs numeric count, never double spaces)", () => {
		const s = stateWith([Paragraph.create([Leaf.text("@anna smith")])]);
		const end = s.doc.length - 1;
		assert.equal(findActiveTrigger(s.doc, end, [MENTION_TRIG]), null);
		assert.deepEqual(findActiveTrigger(s.doc, end, [SPACED_MENTION]), {
			character: "@",
			query: "anna smith",
			from: 1,
			to: end,
		});

		const doubleSpace = stateWith([Paragraph.create([Leaf.text("@anna  smith")])]);
		assert.equal(findActiveTrigger(doubleSpace.doc, doubleSpace.doc.length - 1, [SPACED_MENTION]), null);
	});

	it("suppresses triggers inside CodeBlock and inline Code marks", () => {
		const lang = CodeBlockLanguage.of("ts").addToSet(Mark.none);
		const inBlock = stateWith([CodeBlock.withMarks(lang).create([Leaf.text("@decorator")])]);
		assert.equal(findActiveTrigger(inBlock.doc, 11, [MENTION_TRIG]), null);

		const codeMarks = Code.addToSet(Mark.none);
		const inInline = stateWith([Paragraph.create([Leaf.text("@foo", codeMarks)])]);
		assert.equal(findActiveTrigger(inInline.doc, 5, [MENTION_TRIG]), null);
	});
});
