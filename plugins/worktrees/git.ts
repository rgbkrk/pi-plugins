// Pure git + APFS copy-on-write worktree operations under ~/.pi-worktrees (with automatic Spotlight exclusion via
// .metadata_never_index and optional per-repo .pi-worktree.json bootstrap).

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CreateResult, ProbeResult, RemoveResult, WorktreeInfo } from "./contract.ts";

const execFileAsync = promisify(execFile);

function canonicalPath(p: string): string {
	const resolved = path.resolve(p);
	try {
		return existsSync(resolved) ? realpathSync(resolved) : resolved;
	} catch {
		return resolved;
	}
}

/** Default root for Pi-managed worktrees on this machine. */
export function defaultWorktreesRoot(): string {
	return path.join(os.homedir(), ".pi-worktrees");
}

/** Ensures `rootDir` exists and carries macOS Spotlight / indexer exclusion markers. */
export function ensureWorktreesRoot(rootDir: string): void {
	mkdirSync(rootDir, { recursive: true });
	for (const marker of [".metadata_never_index", ".noindex"]) {
		const markerPath = path.join(rootDir, marker);
		if (!existsSync(markerPath)) {
			writeFileSync(markerPath, "", "utf8");
		}
	}
}

export type RepoWorktreeConfig = {
	readonly clone?: readonly string[] | undefined;
	readonly setup?: string | undefined;
};

const AUTO_CLONE_CANDIDATES = ["node_modules", ".env", ".env.local", ".envrc"] as const;

/** Reads optional `<repoRoot>/.pi-worktree.json`, or returns smart auto-detected ignored paths to APFS-clone. */
export function resolveBootstrapConfig(repoRoot: string): {
	readonly hasConfig: boolean;
	readonly clone: readonly string[];
	readonly setup?: string | undefined;
} {
	const configPath = path.join(repoRoot, ".pi-worktree.json");
	if (existsSync(configPath)) {
		try {
			const parsed = JSON.parse(readFileSync(configPath, "utf8")) as RepoWorktreeConfig;
			const clone = Array.isArray(parsed.clone)
				? parsed.clone.filter((p): p is string => typeof p === "string" && p.trim() !== "" && !path.isAbsolute(p))
				: [];
			return {
				hasConfig: true,
				clone,
				...(typeof parsed.setup === "string" && parsed.setup.trim() !== "" ? { setup: parsed.setup.trim() } : {}),
			};
		} catch {
			// Malformed config falls back to auto-detected defaults.
		}
	}

	const detected = AUTO_CLONE_CANDIDATES.filter((rel) => existsSync(path.join(repoRoot, rel)));
	return { hasConfig: false, clone: detected };
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
	const { stdout } = await execFileAsync("git", args, { cwd, maxBuffer: 4 * 1024 * 1024 });
	return stdout.trim();
}

export function slugifyBranch(raw: string): string {
	const cleaned = raw
		.toLowerCase()
		.replace(/[^a-z0-9/_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.replace(/-{2,}/g, "-")
		.slice(0, 64);
	return cleaned || `wt-${Date.now().toString(36)}`;
}

async function isWorktreeDirty(wtPath: string): Promise<boolean> {
	try {
		const out = await git(wtPath, ["status", "--porcelain"]);
		return out.length > 0;
	} catch {
		return false;
	}
}

export async function listWorktrees(repoPath: string, rootDir = defaultWorktreesRoot()): Promise<WorktreeInfo[]> {
	let repoRoot: string;
	try {
		repoRoot = await git(repoPath, ["rev-parse", "--show-toplevel"]);
	} catch {
		return [];
	}

	const raw = await git(repoRoot, ["worktree", "list", "--porcelain"]);
	const entries: Array<{ path: string; head: string; branch: string }> = [];
	let current: { path: string; head: string; branch: string } | null = null;
	for (const line of raw.split("\n")) {
		if (line.startsWith("worktree ")) {
			if (current) entries.push(current);
			current = { path: line.slice("worktree ".length).trim(), head: "", branch: "(detached)" };
		} else if (current && line.startsWith("HEAD ")) {
			current.head = line.slice("HEAD ".length).trim().slice(0, 10);
		} else if (current && line.startsWith("branch ")) {
			current.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
		}
	}
	if (current) entries.push(current);

	const normalizedRoot = canonicalPath(rootDir);
	const results: WorktreeInfo[] = [];
	for (const entry of entries) {
		const resolved = canonicalPath(entry.path);
		const isManaged = resolved.startsWith(`${normalizedRoot}${path.sep}`);
		const dirty = existsSync(resolved) ? await isWorktreeDirty(resolved) : false;
		results.push({
			path: resolved,
			branch: entry.branch,
			head: entry.head,
			dirty,
			isManaged,
			repoRoot,
		});
	}
	return results;
}

export async function probeRepo(targetPath: string, rootDir = defaultWorktreesRoot()): Promise<ProbeResult> {
	if (!existsSync(targetPath)) {
		return { isGit: false, defaultClonePaths: [], hasConfig: false, worktrees: [] };
	}
	try {
		const repoRoot = await git(targetPath, ["rev-parse", "--show-toplevel"]);
		let branch = "";
		try {
			branch = await git(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
		} catch {
			branch = "HEAD";
		}
		const cfg = resolveBootstrapConfig(repoRoot);
		const worktrees = await listWorktrees(repoRoot, rootDir);
		return {
			isGit: true,
			repoRoot,
			branch,
			defaultClonePaths: [...cfg.clone],
			hasConfig: cfg.hasConfig,
			worktrees,
		};
	} catch {
		return { isGit: false, defaultClonePaths: [], hasConfig: false, worktrees: [] };
	}
}

/** Clones `src` → `dst` using macOS APFS copy-on-write (`cp -cR`), falling back to `cp -a` on non-APFS. */
async function clonePath(src: string, dst: string): Promise<boolean> {
	if (!existsSync(src) || existsSync(dst)) return false;
	mkdirSync(path.dirname(dst), { recursive: true });
	try {
		if (process.platform === "darwin") {
			await execFileAsync("cp", ["-cR", src, dst], { maxBuffer: 4 * 1024 * 1024 });
			return true;
		}
	} catch {
		// Fall through to standard copy if not APFS or cross-volume.
	}
	await execFileAsync("cp", ["-a", src, dst], { maxBuffer: 4 * 1024 * 1024 });
	return true;
}

export async function createWorktree(args: {
	readonly repoPath: string;
	readonly branch?: string | undefined;
	readonly name?: string | undefined;
	readonly reuseClean?: boolean | undefined;
	readonly rootDir?: string | undefined;
}): Promise<CreateResult> {
	const startedAt = Date.now();
	const rootDir = args.rootDir ?? defaultWorktreesRoot();
	ensureWorktreesRoot(rootDir);

	const repoRoot = await git(args.repoPath, ["rev-parse", "--show-toplevel"]);
	const repoName = path.basename(repoRoot).replace(/[^a-zA-Z0-9._-]+/g, "-") || "repo";
	const suffix = Date.now().toString(36).slice(-5);
	const baseSlug = slugifyBranch(args.branch?.trim() || args.name?.trim() || `wt-${suffix}`);
	const branchName = args.branch?.trim() ? baseSlug : `pi/${baseSlug}-${suffix}`;

	// Optional fast reuse of an existing clean managed worktree for heavy repos.
	if (args.reuseClean) {
		const existing = await listWorktrees(repoRoot, rootDir);
		const reusable = existing.find((w) => w.isManaged && !w.dirty && existsSync(w.path));
		if (reusable) {
			await git(reusable.path, ["checkout", "-b", branchName]);
			return {
				path: reusable.path,
				branch: branchName,
				repoRoot,
				cloned: [],
				reused: true,
				durationMs: Date.now() - startedAt,
			};
		}
	}

	const folderName = branchName.replace(/\//g, "-");
	const worktreePath = path.join(rootDir, repoName, folderName);
	mkdirSync(path.dirname(worktreePath), { recursive: true });

	await git(repoRoot, ["worktree", "add", "-b", branchName, worktreePath]);

	// Fast APFS copy-on-write clone of heavy ignored paths (node_modules, .env, or .pi-worktree.json entries).
	const cfg = resolveBootstrapConfig(repoRoot);
	const cloned: string[] = [];
	for (const rel of cfg.clone) {
		const src = path.join(repoRoot, rel);
		const dst = path.join(worktreePath, rel);
		if (await clonePath(src, dst)) cloned.push(rel);
	}

	if (cfg.setup) {
		await execFileAsync("/bin/sh", ["-lc", cfg.setup], { cwd: worktreePath, maxBuffer: 4 * 1024 * 1024 });
	}

	return {
		path: canonicalPath(worktreePath),
		branch: branchName,
		repoRoot,
		cloned,
		reused: false,
		durationMs: Date.now() - startedAt,
	};
}

export async function removeWorktree(args: {
	readonly path: string;
	readonly force?: boolean | undefined;
	readonly rootDir?: string | undefined;
}): Promise<RemoveResult> {
	const rootDir = canonicalPath(args.rootDir ?? defaultWorktreesRoot());
	const target = canonicalPath(args.path);
	if (!target.startsWith(`${rootDir}${path.sep}`)) {
		return {
			ok: false,
			path: target,
			dirty: false,
			error: `Refusing to remove worktree outside ${rootDir}`,
		};
	}

	const dirty = existsSync(target) ? await isWorktreeDirty(target) : false;
	if (dirty && !args.force) {
		return {
			ok: false,
			path: target,
			dirty: true,
			error: "Worktree has uncommitted changes. Pass force: true to discard them.",
		};
	}

	try {
		const commonDir = await git(target, ["rev-parse", "--git-common-dir"]);
		const mainRepo = path.resolve(target, commonDir, "..");
		const removeArgs = args.force ? ["worktree", "remove", "--force", target] : ["worktree", "remove", target];
		await git(mainRepo, removeArgs);
		await git(mainRepo, ["worktree", "prune"]);
		return { ok: true, path: target, dirty };
	} catch (err) {
		return {
			ok: false,
			path: target,
			dirty,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}
