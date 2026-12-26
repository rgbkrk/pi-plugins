import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { Leaf } from "wordgard/doc";
import { GardState } from "wordgard/state";
import { Paragraph } from "wordgard/types";
import {
	buildRefineUserPrompt,
	ComposerRefineModel,
	REFINE_PRESETS,
	REFINE_SYSTEM_PROMPT,
} from "../contract.ts";
import { composerSchemaExtensions, diffChangedRanges, textBetween } from "../schema.ts";

describe("Prompt refiner contract & Wordgard selection splice", () => {
	it("validates ComposerRefineModel presets and default", () => {
		assert.equal(ComposerRefineModel.default, "thinkingmachines/inkling-2-mini");
		for (const preset of REFINE_PRESETS) {
			assert.equal(checkValue(ComposerRefineModel.schema, preset.id), undefined);
		}
		assert.notEqual(checkValue(ComposerRefineModel.schema, "unknown/model"), undefined);
	});

	it("builds clean refine prompts with and without conversation context", () => {
		const plain = buildRefineUserPrompt("uh so basically can you refactor @web.tsx please");
		assert.match(plain, /Draft prompt to tighten:/);
		assert.doesNotMatch(plain, /Recent conversation context/);

		const withCtx = buildRefineUserPrompt("fix that bug in it", "Assistant: Updated trigger-match.ts");
		assert.match(withCtx, /Recent conversation context/);
		assert.match(withCtx, /trigger-match\.ts/);
		assert.match(REFINE_SYSTEM_PROMPT, /@mention/);
	});

	it("splices a refined selection in Wordgard without disturbing surrounding text and computes exact diff ranges", () => {
		const base = GardState.create({ config: composerSchemaExtensions() });
		const doc = base.schema.doc([
			Paragraph.create([Leaf.text("Keep this. Um, basically just like make it faster please. And keep this.")]),
		]);
		let state = base.update({ changes: { from: 0, to: base.doc.length, insert: doc.content } }).state;

		const selFrom = 12; // "Um, basically..."
		const selTo = 58; // "...please."
		const original = textBetween(state.doc, selFrom, selTo);
		assert.equal(original, "Um, basically just like make it faster please.");

		const refined = "Make it faster.";
		const ranges = diffChangedRanges(original, refined, selFrom);
		state = state.update({
			changes: { from: selFrom, to: selTo, insert: [Leaf.text(refined)] },
		}).state;

		assert.equal(textBetween(state.doc, 1, state.doc.length - 1), "Keep this. Make it faster. And keep this.");
		assert.deepEqual(
			ranges.map((r) => textBetween(state.doc, r.from, r.to)),
			["Make", "faster."],
		);
	});
});
