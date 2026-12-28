// The Threads plugin's server facet: SQLite-backed store (~/.pi-threads/threads.sqlite) persisting parent ↔ thread
// session relationships across server restarts and plugin reloads.

import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { allow, constant, defineFacet, deny, type SessionId } from "@earendil-works/pi-roam/v1";
import { type ThreadContextMode, type ThreadRecord, ThreadsStore } from "./contract.ts";

const NOT_PERSON = deny("threads: only a signed-in person may manage threads");

/** Lightweight SQLite store for parent ↔ thread session links. */
export class ThreadsDb {
	private readonly db: DatabaseSync;

	constructor(dbPath?: string) {
		const resolved = dbPath ?? path.join(os.homedir(), ".pi-threads", "threads.sqlite");
		if (resolved !== ":memory:") {
			mkdirSync(path.dirname(resolved), { recursive: true });
		}
		this.db = new DatabaseSync(resolved);
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS threads (
				id TEXT PRIMARY KEY,
				parent_session TEXT NOT NULL,
				thread_session TEXT NOT NULL UNIQUE,
				title TEXT NOT NULL,
				quote TEXT NOT NULL DEFAULT '',
				answer_key TEXT,
				context_mode TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				archived INTEGER NOT NULL DEFAULT 0
			);
			CREATE INDEX IF NOT EXISTS idx_threads_parent ON threads(parent_session, archived, created_at DESC);
		`);
	}

	private toRecord(row: {
		id: string;
		parent_session: string;
		thread_session: string;
		title: string;
		quote: string;
		answer_key: string | null;
		context_mode: string;
		created_at: number;
		archived: number;
	}): ThreadRecord {
		return {
			id: row.id,
			parentSession: row.parent_session as SessionId,
			threadSession: row.thread_session as SessionId,
			title: row.title,
			quote: row.quote,
			...(row.answer_key ? { answerKey: row.answer_key } : {}),
			contextMode: row.context_mode as ThreadContextMode,
			createdAt: Number(row.created_at),
			archived: row.archived === 1,
		};
	}

	list(parentSession: SessionId): ThreadRecord[] {
		const rows = this.db
			.prepare(
				`SELECT id, parent_session, thread_session, title, quote, answer_key, context_mode, created_at, archived
				 FROM threads
				 WHERE parent_session = ? AND archived = 0
				 ORDER BY created_at DESC`,
			)
			.all(parentSession) as Array<{
			id: string;
			parent_session: string;
			thread_session: string;
			title: string;
			quote: string;
			answer_key: string | null;
			context_mode: string;
			created_at: number;
			archived: number;
		}>;
		return rows.map((r) => this.toRecord(r));
	}

	listAll(): ThreadRecord[] {
		const rows = this.db
			.prepare(
				`SELECT id, parent_session, thread_session, title, quote, answer_key, context_mode, created_at, archived
				 FROM threads
				 WHERE archived = 0
				 ORDER BY created_at DESC`,
			)
			.all() as Array<{
			id: string;
			parent_session: string;
			thread_session: string;
			title: string;
			quote: string;
			answer_key: string | null;
			context_mode: string;
			created_at: number;
			archived: number;
		}>;
		return rows.map((r) => this.toRecord(r));
	}

	getByThread(threadSession: SessionId): ThreadRecord | undefined {
		const row = this.db
			.prepare(
				`SELECT id, parent_session, thread_session, title, quote, answer_key, context_mode, created_at, archived
				 FROM threads
				 WHERE thread_session = ?
				 LIMIT 1`,
			)
			.get(threadSession) as
			| {
					id: string;
					parent_session: string;
					thread_session: string;
					title: string;
					quote: string;
					answer_key: string | null;
					context_mode: string;
					created_at: number;
					archived: number;
			  }
			| undefined;
		return row ? this.toRecord(row) : undefined;
	}

	add(input: {
		readonly parentSession: SessionId;
		readonly threadSession: SessionId;
		readonly title: string;
		readonly quote: string;
		readonly answerKey?: string | undefined;
		readonly contextMode: ThreadContextMode;
	}): ThreadRecord {
		const id = crypto.randomUUID();
		const createdAt = Date.now();
		this.db
			.prepare(
				`INSERT INTO threads (id, parent_session, thread_session, title, quote, answer_key, context_mode, created_at, archived)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
			)
			.run(
				id,
				input.parentSession,
				input.threadSession,
				input.title,
				input.quote,
				input.answerKey ?? null,
				input.contextMode,
				createdAt,
			);
		return {
			id,
			parentSession: input.parentSession,
			threadSession: input.threadSession,
			title: input.title,
			quote: input.quote,
			...(input.answerKey ? { answerKey: input.answerKey } : {}),
			contextMode: input.contextMode,
			createdAt,
			archived: false,
		};
	}

	archive(id: string, archived: boolean): void {
		this.db.prepare("UPDATE threads SET archived = ? WHERE id = ?").run(archived ? 1 : 0, id);
	}

	remove(id: string): void {
		this.db.prepare("DELETE FROM threads WHERE id = ?").run(id);
	}

	close(): void {
		this.db.close();
	}
}

export default defineFacet((host) => {
	const store = new ThreadsDb();
	const onExit = () => {
		try {
			store.close();
		} catch {
			// Ignore close errors at exit.
		}
	};
	process.once("exit", onExit);

	host.serve(
		ThreadsStore,
		() => ({
			list: async ({ parentSession }) => ({ threads: store.list(parentSession) }),
			listAll: async () => ({ threads: store.listAll() }),
			getByThread: async ({ threadSession }) => ({ thread: store.getByThread(threadSession) }),
			add: async (input) => ({ thread: store.add(input) }),
			archive: async ({ id, archived }) => {
				store.archive(id, archived);
				return { ok: true };
			},
			remove: async ({ id }) => {
				store.remove(id);
				return { ok: true };
			},
		}),
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : NOT_PERSON),
		},
	);
});
