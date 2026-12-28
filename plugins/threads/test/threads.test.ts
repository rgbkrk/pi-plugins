import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { buildThreadSeedMessage, formatThreadTitle } from "../contract.ts";
import { ThreadsDb } from "../server.ts";

describe("Threads contract & SQLite store", () => {
	it("builds seeded thread messages cleanly for each context mode", () => {
		assert.equal(
			buildThreadSeedMessage({ prompt: "Check perf", quote: "slow loop", contextMode: "none" }),
			"Check perf",
		);

		const excerpt = buildThreadSeedMessage({
			prompt: "Why is this quadratic?",
			quote: "for (const a of xs)\n  for (const b of xs)",
			contextMode: "excerpt",
		});
		assert.match(excerpt, /<parent-context mode="excerpt">/);
		assert.match(excerpt, /> for \(const a of xs\)/);
		assert.match(excerpt, /Why is this quadratic\?$/);

		const message = buildThreadSeedMessage({
			prompt: "Suggest an alternative",
			quote: "use SQLite",
			answerText: "Full assistant explanation about SQLite and FTS5.",
			contextMode: "message",
		});
		assert.match(message, /<parent-context mode="message">/);
		assert.match(message, /Full assistant explanation/);

		const recent = buildThreadSeedMessage({
			prompt: "Compare both options",
			quote: "",
			recentTurns: "User: A or B?\n\nAssistant: Here are the trade-offs.",
			contextMode: "recent",
		});
		assert.match(recent, /<parent-context mode="recent">/);
		assert.match(recent, /Here are the trade-offs/);
	});

	it("persists, lists, looks up, archives, and removes thread links in SQLite", () => {
		const db = new ThreadsDb(":memory:");
		try {
			const parent = "01a20000-0000-7000-8000-000000000001" as SessionId;
			const child = "01a20000-0000-7000-8000-000000000002" as SessionId;
			const added = db.add({
				parentSession: parent,
				threadSession: child,
				title: formatThreadTitle("Investigate dark mode tokens", ""),
				quote: "prefers-color-scheme",
				contextMode: "excerpt",
			});
			assert.equal(added.archived, false);
			assert.equal(db.list(parent).length, 1);
			assert.equal(db.listAll().length, 1);
			assert.equal(db.getByThread(child)?.id, added.id);

			db.archive(added.id, true);
			assert.equal(db.list(parent).length, 0);
			assert.equal(db.listAll().length, 0);

			db.archive(added.id, false);
			assert.equal(db.list(parent).length, 1);

			db.remove(added.id);
			assert.equal(db.getByThread(child), undefined);
		} finally {
			db.close();
		}
	});
});
