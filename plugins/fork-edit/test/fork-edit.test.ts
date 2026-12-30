import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { cloneAndPatchSessionStore, readEditableEntries } from "../store.ts";

function makeFixtureStore(workersDir: string, sessionId: string): void {
	const dir = path.join(workersDir, sessionId);
	mkdirSync(dir, { recursive: true });
	const db = new DatabaseSync(path.join(dir, "store.sqlite"));
	try {
		db.exec(`
			CREATE TABLE "pi.harness.durable:entries" (
				"id" INTEGER NOT NULL PRIMARY KEY,
				"conversation_id" INTEGER NOT NULL,
				"commit_seq" INTEGER NOT NULL,
				"record" TEXT NOT NULL,
				"record$v" INTEGER NOT NULL,
				"$v" INTEGER NOT NULL
			) STRICT;
			CREATE TABLE "pi.harness.durable:entry_heads" (
				"id" INTEGER NOT NULL PRIMARY KEY,
				"conversation_id" INTEGER NOT NULL,
				"$v" INTEGER NOT NULL
			) STRICT;
		`);
		const insert = db.prepare(
			'INSERT INTO "pi.harness.durable:entries" (id, conversation_id, commit_seq, record, "record$v", "$v") VALUES (?, 1, ?, ?, 1, 1)',
		);
		insert.run(
			10,
			1,
			JSON.stringify({
				kind: "pi.harness.input",
				model: [{ role: "user", content: [{ type: "text", text: "Solve this puzzle." }] }],
			}),
		);
		insert.run(
			12,
			2,
			JSON.stringify({
				kind: "pi.assistant",
				model: [
					{
						role: "assistant",
						content: [
							{ type: "thinking", thinking: "Original wrong reasoning", thinkingSignature: "sig123" },
							{ type: "text", text: "Original wrong answer" },
						],
					},
				],
			}),
		);
		insert.run(
			15,
			3,
			JSON.stringify({
				kind: "pi.harness.input",
				model: [{ role: "user", content: [{ type: "text", text: "Later follow-up" }] }],
			}),
		);
		db.prepare('INSERT INTO "pi.harness.durable:entry_heads" (id, conversation_id, "$v") VALUES (15, 1, 1)').run();
	} finally {
		db.close();
	}
}

describe("rgbkrk.fork-edit SQLite snapshot & patch", () => {
	it("reads editable turns, clones via VACUUM INTO, patches thinking + text (stripping signatures), rewinds, and leaves source untouched", () => {
		const workersDir = mkdtempSync(path.join(os.tmpdir(), "pi-fork-edit-test-"));
		const srcId = "01a20000-0000-7000-8000-000000000101";
		const dstId = "01a20000-0000-7000-8000-000000000102";
		try {
			makeFixtureStore(workersDir, srcId);

			const read = readEditableEntries(srcId, workersDir);
			assert.equal(read.entries.length, 3);
			assert.equal(read.entries[1]?.kind, "assistant");
			assert.equal(read.entries[1]?.parts[0]?.kind, "thinking");
			assert.equal(read.entries[1]?.parts[1]?.kind, "text");

			const res = cloneAndPatchSessionStore({
				sourceSession: srcId,
				targetSession: dstId,
				upToEntryId: 12,
				patches: [
					{
						id: 12,
						parts: [
							{ partIndex: 0, text: "Corrected reasoning path" },
							{ partIndex: 1, text: "Corrected answer" },
						],
					},
				],
				workersDir,
			});
			assert.equal(res.ok, true);
			assert.equal(res.patchedCount, 1);
			assert.equal(res.truncatedCount, 1);

			// Forked DB has edited thinking & text, no signature, and entry 15 truncated.
			const forkedRead = readEditableEntries(dstId, workersDir);
			assert.equal(forkedRead.entries.length, 2);
			assert.equal(forkedRead.entries[1]?.parts[0]?.text, "Corrected reasoning path");
			assert.equal(forkedRead.entries[1]?.parts[1]?.text, "Corrected answer");

			const dstDb = new DatabaseSync(path.join(workersDir, dstId, "store.sqlite"), { readOnly: true });
			const raw = dstDb
				.prepare('SELECT record FROM "pi.harness.durable:entries" WHERE id = 12')
				.get() as { record: string };
			dstDb.close();
			const parsed = JSON.parse(raw.record) as { model: [{ content: Array<Record<string, unknown>> }] };
			assert.equal(parsed.model[0].content[0]?.thinkingSignature, undefined);

			// Original source DB is 100% untouched.
			const srcRead = readEditableEntries(srcId, workersDir);
			assert.equal(srcRead.entries.length, 3);
			assert.equal(srcRead.entries[1]?.parts[0]?.text, "Original wrong reasoning");
		} finally {
			rmSync(workersDir, { recursive: true, force: true });
		}
	});
});
