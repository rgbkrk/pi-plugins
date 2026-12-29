import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanSessionTitle } from "../contract.ts";
import { SESSION_NAMER_CHAIN } from "../server.ts";

describe("composer automatic session namer", () => {
	it("sanitizes LLM titles into concise, clean session names", () => {
		assert.equal(cleanSessionTitle('  "Composer Bang Commands."  \nExtra line'), "Composer Bang Commands");
		assert.equal(cleanSessionTitle("Title: **Worktree APFS Bootstrap**!"), "Worktree APFS Bootstrap");
		assert.equal(cleanSessionTitle("   "), undefined);
		const longTitle = cleanSessionTitle("A".repeat(80));
		assert.ok(longTitle && longTitle.length <= 48);
	});

	it("tries local Inkling-2-Mini first, then falls back to Kilo Inkling-2-Small", () => {
		assert.equal(SESSION_NAMER_CHAIN[0]?.model, "thinkingmachines/Inkling-2-Mini");
		assert.equal(SESSION_NAMER_CHAIN[1]?.model, "thinkingmachines/inkling-2-small");
	});
});
