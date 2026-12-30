// Pure SQLite operations for reading, snapshotting (`VACUUM INTO`), and patching a Pi Roam session's
// `pi.harness.durable:entries` table into a new forked session without mutating the original session.

import { existsSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EditableEntry, EditablePart, EntryPatch } from "./contract.ts";

const ENTRIES_TABLE = '"pi.harness.durable:entries"';
const HEADS_TABLE = '"pi.harness.durable:entry_heads"';
const TASKS_TABLE = '"pi.harness.durable:tasks"';
const SUBMISSIONS_TABLE = '"pi.harness.durable:submissions"';

/** Default directory where Pi Roam stores per-session worker SQLite databases. */
export function defaultWorkersDir(): string {
	return path.join(os.homedir(), "Library", "Application Support", "Pi", "pis", "default", "workers");
}

function storePathFor(session: string, workersDir: string): string {
	return path.join(workersDir, session, "store.sqlite");
}

type DurableRecord = {
	kind?: string;
	model?: Array<{
		role?: string;
		content?: Array<Record<string, unknown>> | string;
	}>;
	[key: string]: unknown;
};

/** Reads all editable `user` and `assistant` turns (including `thinking` and `text` blocks) from `sourceSession`. */
export function readEditableEntries(
	sourceSession: string,
	workersDir = defaultWorkersDir(),
): { readonly entries: EditableEntry[]; readonly error?: string | undefined } {
	const dbPath = storePathFor(sourceSession, workersDir);
	if (!existsSync(dbPath)) {
		return { entries: [], error: "Session worker database not found on disk yet." };
	}

	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const rows = db
			.prepare(`SELECT id, record FROM ${ENTRIES_TABLE} WHERE conversation_id = 1 ORDER BY id ASC`)
			.all() as Array<{ id: number; record: string }>;

		const entries: EditableEntry[] = [];
		for (const row of rows) {
			let rec: DurableRecord;
			try {
				rec = JSON.parse(row.record) as DurableRecord;
			} catch {
				continue;
			}
			const isUser = rec.kind === "pi.harness.input";
			const isAssistant = rec.kind === "pi.assistant";
			if (!isUser && !isAssistant) continue;

			const msg = rec.model?.[0];
			if (!msg) continue;

			const parts: EditablePart[] = [];
			if (typeof msg.content === "string") {
				parts.push({ partIndex: -1, kind: "text", text: msg.content });
			} else if (Array.isArray(msg.content)) {
				for (let i = 0; i < msg.content.length; i += 1) {
					const block = msg.content[i];
					if (!block || typeof block !== "object") continue;
					if (block.type === "thinking" && typeof block.thinking === "string") {
						parts.push({ partIndex: i, kind: "thinking", text: block.thinking });
					} else if (block.type === "text" && typeof block.text === "string") {
						parts.push({ partIndex: i, kind: "text", text: block.text });
					}
				}
			}

			if (parts.length > 0) {
				entries.push({
					id: Number(row.id),
					kind: isUser ? "user" : "assistant",
					parts,
				});
			}
		}
		return { entries };
	} catch (err) {
		return { entries: [], error: err instanceof Error ? err.message : String(err) };
	} finally {
		db.close();
	}
}

/**
 * Safely snapshots `sourceSession`'s `store.sqlite` via `VACUUM INTO` into `targetSession`'s worker directory,
 * optionally rewinds past `upToEntryId`, and applies `patches` to the cloned `pi.harness.durable:entries` rows.
 */
export function cloneAndPatchSessionStore(args: {
	readonly sourceSession: string;
	readonly targetSession: string;
	readonly patches: readonly EntryPatch[];
	readonly upToEntryId?: number | undefined;
	readonly workersDir?: string | undefined;
}): {
	readonly ok: boolean;
	readonly patchedCount: number;
	readonly truncatedCount: number;
	readonly error?: string | undefined;
} {
	const workersDir = args.workersDir ?? defaultWorkersDir();
	const srcPath = storePathFor(args.sourceSession, workersDir);
	const dstPath = storePathFor(args.targetSession, workersDir);

	if (!existsSync(srcPath)) {
		return { ok: false, patchedCount: 0, truncatedCount: 0, error: "Source session database not found." };
	}

	mkdirSync(path.dirname(dstPath), { recursive: true });
	for (const suffix of ["", "-wal", "-shm"]) {
		const p = `${dstPath}${suffix}`;
		if (existsSync(p)) rmSync(p, { force: true });
	}

	// Snapshot the live source DB safely via VACUUM INTO (handles WAL cleanly without mutating the source).
	const srcDb = new DatabaseSync(srcPath, { readOnly: true });
	try {
		const escapedDst = dstPath.replace(/'/g, "''");
		srcDb.exec(`VACUUM INTO '${escapedDst}'`);
	} catch (err) {
		return {
			ok: false,
			patchedCount: 0,
			truncatedCount: 0,
			error: `Snapshot failed: ${err instanceof Error ? err.message : String(err)}`,
		};
	} finally {
		srcDb.close();
	}

	let patchedCount = 0;
	let truncatedCount = 0;
	const dstDb = new DatabaseSync(dstPath);
	try {
		dstDb.exec("BEGIN IMMEDIATE");

		if (args.upToEntryId !== undefined) {
			const cutoff = args.upToEntryId;
			const del = dstDb
				.prepare(`DELETE FROM ${ENTRIES_TABLE} WHERE conversation_id = 1 AND id > ?`)
				.run(cutoff);
			truncatedCount = Number(del.changes ?? 0);

			// Keep `entry_heads` consistent with the rewound conversation head.
			try {
				dstDb.prepare(`DELETE FROM ${HEADS_TABLE} WHERE conversation_id = 1 AND id > ?`).run(cutoff);
				const headExists = dstDb
					.prepare(`SELECT 1 FROM ${HEADS_TABLE} WHERE conversation_id = 1 LIMIT 1`)
					.get();
				if (!headExists) {
					dstDb
						.prepare(`INSERT OR IGNORE INTO ${HEADS_TABLE} (id, conversation_id, "$v") VALUES (?, 1, 1)`)
						.run(cutoff);
				}
			} catch {
				// Older or minimal test schemas may not require head rows.
			}

			// Clear any tasks/submissions beyond the cutoff so the forked worker starts idle.
			for (const tbl of [TASKS_TABLE, SUBMISSIONS_TABLE]) {
				try {
					dstDb.prepare(`DELETE FROM ${tbl} WHERE conversation_id = 1 AND id > ?`).run(cutoff);
				} catch {
					// Ignore if absent in minimal test DBs.
				}
			}
		}

		const selectStmt = dstDb.prepare(`SELECT record FROM ${ENTRIES_TABLE} WHERE id = ? AND conversation_id = 1`);
		const updateStmt = dstDb.prepare(`UPDATE ${ENTRIES_TABLE} SET record = ? WHERE id = ? AND conversation_id = 1`);

		for (const patch of args.patches) {
			if (args.upToEntryId !== undefined && patch.id > args.upToEntryId) continue;
			const row = selectStmt.get(patch.id) as { record: string } | undefined;
			if (!row) continue;

			let rec: DurableRecord;
			try {
				rec = JSON.parse(row.record) as DurableRecord;
			} catch {
				continue;
			}
			const msg = rec.model?.[0];
			if (!msg) continue;

			let changed = false;
			for (const partPatch of patch.parts) {
				if (partPatch.partIndex === -1 && typeof msg.content === "string") {
					if (msg.content !== partPatch.text) {
						msg.content = partPatch.text;
						changed = true;
					}
					continue;
				}
				if (!Array.isArray(msg.content)) continue;
				const block = msg.content[partPatch.partIndex];
				if (!block || typeof block !== "object") continue;

				if (block.type === "thinking" && typeof block.thinking === "string") {
					if (block.thinking !== partPatch.text) {
						block.thinking = partPatch.text;
						// Strip cryptographic thinking signatures on edited thoughts so no provider rejects them.
						delete block.thinkingSignature;
						delete block.thoughtSignature;
						delete block.signature;
						changed = true;
					}
				} else if (block.type === "text" && typeof block.text === "string") {
					if (block.text !== partPatch.text) {
						block.text = partPatch.text;
						changed = true;
					}
				}
			}

			if (changed) {
				updateStmt.run(JSON.stringify(rec), patch.id);
				patchedCount += 1;
			}
		}

		dstDb.exec("COMMIT");
		return { ok: true, patchedCount, truncatedCount };
	} catch (err) {
		try {
			dstDb.exec("ROLLBACK");
		} catch {
			// Ignore rollback errors.
		}
		return {
			ok: false,
			patchedCount,
			truncatedCount,
			error: err instanceof Error ? err.message : String(err),
		};
	} finally {
		dstDb.close();
	}
}
