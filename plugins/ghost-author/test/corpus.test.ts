import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	cleanGhostCompletion,
	compactText,
	formatCompactedSteps,
	parseStructuredCompletion,
} from "../contract.ts";
import { isUsablePrompt, parseHistoryJsonl, PromptCorpusDb } from "../corpus.ts";

describe("Ghost Author SQLite corpus & completion cleanup", () => {
	it("filters usable human prompts and drops blobs, URLs, and code fences", () => {
		assert.equal(isUsablePrompt("ABCs - commit and push"), true);
		assert.equal(isUsablePrompt("short"), false);
		assert.equal(isUsablePrompt("/compact"), false);
		assert.equal(isUsablePrompt('{"json": true}'), false);
		assert.equal(isUsablePrompt("```ts\nconst x = 1;\n```"), false);
		assert.equal(isUsablePrompt("https://github.com/rgbkrk/pi-plugins"), false);
	});

	it("indexes prompts in SQLite FTS5 and retrieves relevant examples with live/accepted boost", () => {
		const db = new PromptCorpusDb(":memory:", "/nonexistent-test-home");
		try {
			const codex = [
				JSON.stringify({ text: "Write tests for the Wordgard composer and push." }),
				JSON.stringify({ text: "Let's wire up the voice daemon socket." }),
			].join("\n");
			const claude = [
				JSON.stringify({ display: "ABCs - commit and push everything cleanly." }),
				JSON.stringify({ display: "Fix the Wordgard gap cursor below code blocks." }),
			].join("\n");

			for (const row of [...parseHistoryJsonl(codex, "codex"), ...parseHistoryJsonl(claude, "claude")]) {
				db.record(row.text, false, row.project);
			}
			assert.equal(db.count(), 4);

			const top = db.examplesFor("Wordgard composer gap cursor tests", 2);
			assert.equal(top.length, 2);
			assert.ok(top.every((t) => /Wordgard/i.test(t)));

			// Deduplication + accepted boost
			db.record("Write tests for the Wordgard composer and push.", true);
			assert.equal(db.count(), 4);
		} finally {
			db.close();
		}
	});

	it("strips echoed prefix and ensures clean spacing on continuations", () => {
		assert.equal(cleanGhostCompletion("Let's wire up the tests", "Let's wire"), " up the tests");
		assert.equal(cleanGhostCompletion("and push v0.4.6", "commit"), " and push v0.4.6");
		assert.equal(cleanGhostCompletion("  and push", "commit "), "and push");
		assert.equal(cleanGhostCompletion('"Commit and push that"', ""), "Commit and push that");
	});

	it("parses structured JSON completions and suppresses low-confidence filler", () => {
		const good = JSON.stringify({ continuation: "and write unit tests for it.", confidence: 0.85 });
		assert.equal(parseStructuredCompletion(good, "Let's fix that"), " and write unit tests for it.");

		const low = JSON.stringify({ continuation: "maybe something else", confidence: 0.2 });
		assert.equal(parseStructuredCompletion(low, "Let's fix that"), "");

		const fenced = "```json\n" + JSON.stringify({ continuation: "Commit and push.", confidence: 0.9 }) + "\n```";
		assert.equal(parseStructuredCompletion(fenced, ""), "Commit and push.");

		// Never leak truncated JSON payloads into the composer!
		assert.equal(parseStructuredCompletion('{"confidence":0.46,"continuation":"Can you check', ""), "");
	});

	it("smart-compacts long messages with head+tail ellipsis and marks omitted tool steps", () => {
		const longMsg = `${"Opening topic sentence here. ".repeat(5)}${"middle filler ".repeat(30)}Closing question at the end?`;
		const compacted = compactText(longMsg, 140);
		assert.ok(compacted.length <= 145);
		assert.ok(compacted.includes(" … "));
		assert.ok(compacted.startsWith("Opening topic"));
		assert.ok(compacted.endsWith("Closing question at the end?"));

		const steps = formatCompactedSteps(["s1", "s2", "s3", "s4", "s5"], 3);
		assert.match(steps, /2 earlier tool steps omitted/);
		assert.match(steps, /- s3\n- s4\n- s5$/);
	});
});
