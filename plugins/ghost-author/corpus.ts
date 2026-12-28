// SQLite-backed personal prompt corpus (~/.pi-ghost-author/corpus.sqlite) using Node's built-in `node:sqlite`.
// Backfills automatically from ~/.codex/history.jsonl and ~/.claude/history.jsonl, indexes prompts with FTS5 for
// sub-millisecond BM25 retrieval, and records live Pi Roam sends & Tab-accepted ghost completions.

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type PromptSource = "live" | "codex" | "claude" | "kilo" | "opencode";

const STOP_WORDS = new Set([
	"the", "and", "for", "that", "this", "with", "you", "can", "are", "have", "from", "was", "not", "but", "just",
	"like", "into", "what", "when", "then", "also", "some", "here", "there", "about", "would", "could", "should",
]);

/** Extracts clean FTS5 query terms from free text. */
export function extractQueryTerms(text: string, maxTerms = 12): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of text.toLowerCase().split(/[^a-z0-9_]+/)) {
		if (raw.length < 3 || STOP_WORDS.has(raw) || seen.has(raw)) continue;
		seen.add(raw);
		out.push(raw);
		if (out.length >= maxTerms) break;
	}
	return out;
}

/** Keeps crisp, human-written prompts (drops pasted logs, stack traces, cron tasks, slash-only commands, and huge blobs). */
export function isUsablePrompt(raw: string): boolean {
	const text = raw.replace(/\s+/g, " ").trim();
	if (text.length < 8 || text.length > 260) return false;
	if (text.startsWith("/") && !text.includes(" ")) return false;
	if (text.startsWith("{") || text.startsWith("[") || text.startsWith("<") || text.includes("```")) return false;
	if (/^(https?:\/\/\S+)$/i.test(text)) return false;
	return true;
}

/** Reads human user text prompts (read-only) from a Kilo / OpenCode Drizzle SQLite database (`message` + `part` tables). */
export function readKiloSqlitePrompts(dbPath: string, source: PromptSource): ParsedHistoryRow[] {
	const out: ParsedHistoryRow[] = [];
	const extDb = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const hasTables = extDb
			.prepare("SELECT COUNT(*) as n FROM sqlite_master WHERE type='table' AND name IN ('message', 'part')")
			.get() as { n: number };
		if (Number(hasTables.n) < 2) return out;

		const rows = extDb
			.prepare(
				`SELECT m.time_created as ts,
				        json_extract(p.data, '$.text') as text,
				        json_extract(p.data, '$.synthetic') as synthetic,
				        COALESCE(s.directory, '') as project
				 FROM message m
				 JOIN part p ON p.message_id = m.id
				 LEFT JOIN session s ON s.id = m.session_id
				 WHERE json_extract(m.data, '$.role') = 'user'
				   AND json_extract(p.data, '$.type') = 'text'`,
			)
			.all() as Array<{ ts?: number; text?: unknown; synthetic?: unknown; project?: unknown }>;

		for (const row of rows) {
			if (row.synthetic === 1 || row.synthetic === true) continue;
			if (typeof row.text !== "string" || !isUsablePrompt(row.text)) continue;
			const clean = row.text.replace(/\s+/g, " ").trim();
			const rawTs = typeof row.ts === "number" ? row.ts : Date.now();
			const ts = rawTs > 0 && rawTs < 1e12 ? rawTs * 1000 : rawTs;
			const project = typeof row.project === "string" ? row.project.slice(0, 200) : "";
			out.push({ text: clean, source, project, ts });
		}
	} finally {
		extDb.close();
	}
	return out;
}

export type ParsedHistoryRow = {
	readonly text: string;
	readonly source: PromptSource;
	readonly project: string;
	readonly ts: number;
};

/** Parses newline-delimited JSONL history (Codex `{ text, ts }`, Claude `{ display, timestamp, project }`). */
export function parseHistoryJsonl(raw: string, source: PromptSource): ParsedHistoryRow[] {
	const out: ParsedHistoryRow[] = [];
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			const obj = JSON.parse(trimmed) as {
				text?: unknown;
				display?: unknown;
				ts?: unknown;
				timestamp?: unknown;
				project?: unknown;
			};
			const candidate = typeof obj.text === "string" ? obj.text : typeof obj.display === "string" ? obj.display : "";
			if (!isUsablePrompt(candidate)) continue;
			const clean = candidate.replace(/\s+/g, " ").trim();
			const rawTs = typeof obj.timestamp === "number" ? obj.timestamp : typeof obj.ts === "number" ? obj.ts : 0;
			// Normalize seconds vs ms timestamps.
			const ts = rawTs > 0 && rawTs < 1e12 ? rawTs * 1000 : rawTs || Date.now();
			const project = typeof obj.project === "string" ? obj.project.slice(0, 200) : "";
			out.push({ text: clean, source, project, ts });
		} catch {
			// Skip malformed lines.
		}
	}
	return out;
}

/** SQLite + FTS5 personal prompt database with automatic Codex & Claude history backfill. */
export class PromptCorpusDb {
	private readonly db: DatabaseSync;
	private backfilled = false;
	private readonly homeDir: string;

	constructor(dbPath?: string, homeDir = os.homedir()) {
		this.homeDir = homeDir;
		const resolved = dbPath ?? path.join(homeDir, ".pi-ghost-author", "corpus.sqlite");
		if (resolved !== ":memory:") {
			mkdirSync(path.dirname(resolved), { recursive: true });
		}
		this.db = new DatabaseSync(resolved);
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS meta (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS prompts (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				text TEXT NOT NULL UNIQUE COLLATE NOCASE,
				source TEXT NOT NULL,
				project TEXT NOT NULL DEFAULT '',
				ts INTEGER NOT NULL,
				accepted_count INTEGER NOT NULL DEFAULT 0
			);
			CREATE VIRTUAL TABLE IF NOT EXISTS prompts_fts USING fts5(
				text,
				content='prompts',
				content_rowid='id'
			);
			CREATE TRIGGER IF NOT EXISTS prompts_ai AFTER INSERT ON prompts BEGIN
				INSERT INTO prompts_fts(rowid, text) VALUES (new.id, new.text);
			END;
			CREATE TRIGGER IF NOT EXISTS prompts_ad AFTER DELETE ON prompts BEGIN
				INSERT INTO prompts_fts(prompts_fts, rowid, text) VALUES ('delete', old.id, old.text);
			END;
		`);
	}

	/** Backfills `~/.codex/history.jsonl` and `~/.claude/history.jsonl` whenever their mtime advances. */
	backfillIfNeeded(): { readonly inserted: number; readonly total: number } {
		if (this.backfilled) return { inserted: 0, total: this.count() };
		this.backfilled = true;

		const jsonlSources: Array<[string, PromptSource]> = [
			[path.join(this.homeDir, ".claude", "history.jsonl"), "claude"],
			[path.join(this.homeDir, ".codex", "history.jsonl"), "codex"],
		];

		const sqliteSources: Array<[string, string, PromptSource]> = [
			[path.join(this.homeDir, ".local", "share", "kilo", "kilo.db"), "kilo", "kilo"],
			[path.join(this.homeDir, ".local", "share", "kilo", "kilo-rc.db"), "kilo-rc", "kilo"],
			[path.join(this.homeDir, ".local", "share", "kilo2", "kilo2-v2.db"), "kilo2", "kilo"],
			[path.join(this.homeDir, ".local", "share", "opencode", "opencode.db"), "opencode", "opencode"],
		];

		let inserted = 0;
		const getMeta = this.db.prepare("SELECT value FROM meta WHERE key = ?");
		const setMeta = this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
		const upsert = this.db.prepare(
			"INSERT OR IGNORE INTO prompts (text, source, project, ts) VALUES (?, ?, ?, ?)",
		);

		for (const [filePath, source] of jsonlSources) {
			try {
				if (!existsSync(filePath)) continue;
				const mtime = String(Math.floor(statSync(filePath).mtimeMs));
				const metaKey = `mtime:${source}`;
				const prev = getMeta.get(metaKey) as { value?: string } | undefined;
				if (prev?.value === mtime) continue;

				const raw = readFileSync(filePath, "utf8");
				const rows = parseHistoryJsonl(raw, source);
				this.db.exec("BEGIN");
				try {
					for (const row of rows) {
						const info = upsert.run(row.text, row.source, row.project, row.ts);
						inserted += Number(info.changes);
					}
					setMeta.run(metaKey, mtime);
					this.db.exec("COMMIT");
				} catch (err) {
					this.db.exec("ROLLBACK");
					throw err;
				}
			} catch {
				// Non-fatal if a source file is unreadable.
			}
		}

		for (const [dbPath, keyName, source] of sqliteSources) {
			try {
				if (!existsSync(dbPath)) continue;
				const mtime = String(Math.floor(statSync(dbPath).mtimeMs));
				const metaKey = `mtime:${keyName}`;
				const prev = getMeta.get(metaKey) as { value?: string } | undefined;
				if (prev?.value === mtime) continue;

				const rows = readKiloSqlitePrompts(dbPath, source);
				this.db.exec("BEGIN");
				try {
					for (const row of rows) {
						const info = upsert.run(row.text, row.source, row.project, row.ts);
						inserted += Number(info.changes);
					}
					setMeta.run(metaKey, mtime);
					this.db.exec("COMMIT");
				} catch (err) {
					this.db.exec("ROLLBACK");
					throw err;
				}
			} catch {
				// Non-fatal if a SQLite source is locked or unreadable.
			}
		}

		return { inserted, total: this.count() };
	}

	/** Records a live prompt sent from Pi Roam (or boosts `accepted_count` on Tab accept). */
	record(text: string, accepted = false, project = ""): void {
		const clean = text.replace(/\s+/g, " ").trim();
		if (!isUsablePrompt(clean)) return;
		const now = Date.now();
		this.db
			.prepare(
				`INSERT INTO prompts (text, source, project, ts, accepted_count)
				 VALUES (?, 'live', ?, ?, ?)
				 ON CONFLICT(text) DO UPDATE SET
				   ts = excluded.ts,
				   source = 'live',
				   accepted_count = prompts.accepted_count + excluded.accepted_count`,
			)
			.run(clean, project.slice(0, 200), now, accepted ? 1 : 0);
	}

	/** Retrieves top `limit` personal prompt examples using FTS5 BM25 + live/accepted boost, falling back to recent prompts. */
	examplesFor(queryText: string, limit = 7): readonly string[] {
		this.backfillIfNeeded();
		const terms = extractQueryTerms(queryText, 10);
		const results: string[] = [];
		const seen = new Set<string>();

		if (terms.length > 0) {
			const ftsQuery = terms.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
			try {
				const rows = this.db
					.prepare(
						`SELECT p.text
						 FROM prompts_fts f
						 JOIN prompts p ON p.id = f.rowid
						 WHERE prompts_fts MATCH ?
						 ORDER BY (bm25(prompts_fts) - (CASE WHEN p.source = 'live' THEN 1.5 ELSE 0 END) - (p.accepted_count * 0.8)) ASC
						 LIMIT ?`,
					)
					.all(ftsQuery, limit) as Array<{ text: string }>;
				for (const r of rows) {
					const k = r.text.toLowerCase();
					if (!seen.has(k)) {
						seen.add(k);
						results.push(r.text);
					}
				}
			} catch {
				// Fall through to recency fallback.
			}
		}

		if (results.length < limit) {
			const recent = this.db
				.prepare(
					`SELECT text FROM prompts
					 ORDER BY (CASE WHEN source = 'live' THEN 1 ELSE 0 END) DESC, accepted_count DESC, ts DESC
					 LIMIT ?`,
				)
				.all(limit) as Array<{ text: string }>;
			for (const r of recent) {
				if (results.length >= limit) break;
				const k = r.text.toLowerCase();
				if (!seen.has(k)) {
					seen.add(k);
					results.push(r.text);
				}
			}
		}

		return results;
	}

	count(): number {
		const row = this.db.prepare("SELECT COUNT(*) as n FROM prompts").get() as { n: number };
		return Number(row.n);
	}

	close(): void {
		this.db.close();
	}
}
