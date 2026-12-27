import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Leaf, Mark } from "wordgard/doc";
import { GardSelection, GardState } from "wordgard/state";
import { CodeBlock, CodeBlockLanguage, LineBreak, Paragraph, Strong } from "wordgard/types";
import {
	composerSchemaExtensions,
	DictatedMark,
	diffChangedRanges,
	docToSendParts,
	ghostTextField,
	isDocEmpty,
	MentionLeaf,
	setGhostTextEffect,
	textBetween,
	trackedSpansField,
	trackSpanEffect,
} from "../schema.ts";

describe("Wordgard rich composer schema", () => {
	it("creates state, serializes rich marks, dictated spans, and mention chips, and maps tracked spans", () => {
		let state = GardState.create({ config: composerSchemaExtensions() });
		assert.equal(isDocEmpty(state.doc), true);

		const dictMarks = DictatedMark.addToSet(Mark.none);
		const boldMarks = Strong.addToSet(Mark.none);

		// Insert "Hello " + bold "world" + dictated "spoken text" + mention chip
		const tr1 = state.update({
			changes: {
				from: 1,
				to: 1,
				insert: [
					Leaf.text("Hello "),
					Leaf.text("world", boldMarks),
					Leaf.text(" "),
					Leaf.text("spoken text", dictMarks),
					Leaf.text(" "),
					MentionLeaf.of({
						id: "m1",
						type: "pi.files.file" as never,
						subject: { path: "README.md" },
						label: "README.md",
					}),
				],
			},
			effects: [trackSpanEffect.of({ kind: "set", id: "s1", from: 13, to: 24 })],
		});
		state = tr1.state;
		assert.equal(isDocEmpty(state.doc), false);

		const parts = docToSendParts(state.doc);
		assert.equal(parts.length, 2);
		assert.equal(parts[0], "Hello **world** <transcript>spoken text</transcript> ");
		assert.deepEqual(parts[1], {
			kind: "mention",
			type: "pi.files.file",
			subject: { path: "README.md" },
			label: "README.md",
		});

		// Typing before the dictation span maps [from, to] forward automatically!
		const tr2 = state.update({
			changes: { from: 1, to: 1, insert: [Leaf.text("Hey! ")] },
		});
		const mapped = tr2.state.field(trackedSpansField).get("s1");
		assert.deepEqual(mapped, { from: 18, to: 29 });

		// textBetween extracts exact character slices cleanly and DictatedMark is non-inclusive at end
		assert.equal(textBetween(tr2.state.doc, 1, 6), "Hey! ");
		assert.equal(DictatedMark.type.inclusive, false);

		// Draft JSON round-trip (used for localStorage draft persistence across reloads)
		const serialized = JSON.stringify(tr2.state.doc.toJSON());
		const restored = tr2.state.schema.nodeFromJSON(JSON.parse(serialized));
		assert.deepEqual(docToSendParts(restored as never), docToSendParts(tr2.state.doc));

		// Verify LineBreak and CodeBlock serialize cleanly to Markdown newlines and fenced blocks
		const langMarks = CodeBlockLanguage.of("ts").addToSet(Mark.none);
		const richDoc = state.schema.doc([
			Paragraph.create([Leaf.text("line1"), LineBreak, Leaf.text("line2")]),
			CodeBlock.withMarks(langMarks).create([Leaf.text("const x = 1;")]),
		]);
		assert.deepEqual(docToSendParts(richDoc), ["line1\nline2\n\n```ts\nconst x = 1;\n```"]);
	});

	it("keeps ghost text on a focus click at the same caret, but clears it on edits or selection changes", () => {
		const empty = GardState.create({ config: composerSchemaExtensions() });
		const ghost = { pos: empty.selection.head, text: "Try the next step" };
		const suggested = empty.update({ effects: [setGhostTextEffect.of(ghost)] }).state;
		const focused = suggested.update({
			selection: GardSelection.Text.create({ anchor: ghost.pos }),
			userEvent: "select.pointer",
		}).state;
		assert.deepEqual(focused.field(ghostTextField), ghost);

		const edited = focused.update({ changes: { from: ghost.pos, insert: [Leaf.text("a")] } }).state;
		assert.equal(edited.field(ghostTextField), null);
		const draft = edited.update({
			selection: GardSelection.Text.create({ anchor: 1 }),
			effects: [setGhostTextEffect.of(ghost)],
		}).state;
		for (const selection of [
			GardSelection.Text.create({ anchor: 2 }),
			GardSelection.Text.create({ anchor: 2, head: 1 }),
		]) {
			assert.equal(draft.update({ selection }).state.field(ghostTextField), null);
		}
	});

	it("computes word-level diff ranges highlighting only changed/added words even on long transcripts", () => {
		const oldText = "I work on interact using auto merge today";
		const newText = "I work on nteract using Automerge today";
		const ranges = diffChangedRanges(oldText, newText, 10);
		const slices = ranges.map((r) => newText.slice(r.from - 10, r.to - 10));
		assert.deepEqual(slices, ["nteract", "Automerge"]);
		assert.deepEqual(diffChangedRanges(newText, newText, 10), []);

		// Long 300-word prefix should strip cleanly and highlight ONLY the single changed word at the end
		const prefix = "already polished sentence here ".repeat(100);
		const longOld = `${prefix}using interact`;
		const longNew = `${prefix}using nteract`;
		const longRanges = diffChangedRanges(longOld, longNew, 0);
		assert.deepEqual(
			longRanges.map((r) => longNew.slice(r.from, r.to)),
			["nteract"],
		);
	});
});
