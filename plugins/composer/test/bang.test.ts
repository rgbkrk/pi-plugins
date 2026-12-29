import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MentionTypeName } from "@earendil-works/pi-roam/v1/mentions";
import { Leaf, Mark } from "wordgard/doc";
import { GardState } from "wordgard/state";
import { CodeBlock, CodeBlockLanguage, LineBreak, Paragraph } from "wordgard/types";
import { bangLineAt, bangOnlyDoc } from "../bang.ts";
import { composerSchemaExtensions, MentionLeaf } from "../schema.ts";

function stateWith(blocks: Parameters<GardState["schema"]["doc"]>[0]): GardState {
	const base = GardState.create({ config: composerSchemaExtensions() });
	const doc = base.schema.doc(blocks);
	return base.update({ changes: { from: 0, to: base.doc.length, insert: doc.content } }).state;
}

const mention = () =>
	MentionLeaf.of({
		id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
		type: "pi.sessions.session" as MentionTypeName,
		subject: {},
		label: "s",
	});

describe("bang line detection", () => {
	it("detects a bang paragraph at the caret", () => {
		const s = stateWith([Paragraph.create([Leaf.text("!git status")])]);
		const bang = bangLineAt(s.doc, 5);
		assert.equal(bang?.kind, "command");
		assert.equal(bang?.kind === "command" ? bang.command : undefined, "git status");
	});

	it("ignores ordinary paragraphs and bangs inside code blocks", () => {
		const s = stateWith([Paragraph.create([Leaf.text("git status")])]);
		assert.equal(bangLineAt(s.doc, 3), null);
		const inCode = stateWith([
			CodeBlock.withMarks(CodeBlockLanguage.of("shell").addToSet(Mark.none)).create([Leaf.text("!pwd")]),
		]);
		assert.equal(bangLineAt(inCode.doc, 2), null);
	});

	it("returns null for a bare bang and blocked for chips or soft breaks", () => {
		const bare = stateWith([Paragraph.create([Leaf.text("!")])]);
		assert.equal(bangLineAt(bare.doc, 2), null);
		const chip = stateWith([Paragraph.create([Leaf.text("!see "), mention()])]);
		assert.equal(bangLineAt(chip.doc, 4)?.kind, "blocked");
		const soft = stateWith([Paragraph.create([Leaf.text("!pwd"), LineBreak, Leaf.text("more")])]);
		assert.equal(bangLineAt(soft.doc, 3)?.kind, "blocked");
	});

	it("detects a bang line after another block, not mid-list confusion", () => {
		const s = stateWith([
			Paragraph.create([Leaf.text("hello")]),
			Paragraph.create([Leaf.text("!pwd")]),
		]);
		const bang = bangLineAt(s.doc, s.doc.length - 1);
		assert.equal(bang?.kind === "command" ? bang.command : undefined, "pwd");
	});
});

describe("bang-only draft detection", () => {
	it("accepts a single bang paragraph", () => {
		const s = stateWith([Paragraph.create([Leaf.text("!pwd")])]);
		assert.equal(bangOnlyDoc(s.doc)?.command, "pwd");
	});

	it("rejects multi-block drafts, prose before the bang, and chips", () => {
		assert.equal(
			bangOnlyDoc(stateWith([Paragraph.create([Leaf.text("!pwd")]), Paragraph.create([])]).doc),
			null,
		);
		assert.equal(
			bangOnlyDoc(stateWith([Paragraph.create([Leaf.text("run !pwd")])]).doc),
			null,
		);
		assert.equal(
			bangOnlyDoc(stateWith([Paragraph.create([Leaf.text("!see "), mention()])]).doc),
			null,
		);
	});

	it("rejects bang paragraphs with output blocks, which submit as a message", () => {
		const s = stateWith([
			Paragraph.create([Leaf.text("!pwd")]),
			CodeBlock.withMarks(CodeBlockLanguage.of("shell").addToSet(Mark.none)).create([Leaf.text("/tmp")]),
			Paragraph.create([]),
		]);
		assert.equal(bangOnlyDoc(s.doc), null);
	});
});
