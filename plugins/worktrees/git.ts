// Pure git + APFS copy-on-write worktree operations under ~/.pi-worktrees (with automatic Spotlight exclusion via
// .metadata_never_index and optional per-repo .pi-worktree.json bootstrap).

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CreateResult, ProbeResult, RemoveResult, WorktreeInfo, WorktreeProfileSummary } from "./contract.ts";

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

export type WorktreeProfileConfig = {
	readonly label?: string | undefined;
	readonly clone?: readonly string[] | undefined;
	readonly setup?: string | undefined;
};

export type RepoWorktreeConfig = {
	readonly baseRef?: string | undefined;
	readonly clone?: readonly string[] | undefined;
	readonly setup?: string | undefined;
	readonly profiles?: Readonly<Record<string, WorktreeProfileConfig>> | undefined;
};

export type GlobalWorktreesConfig = {
	readonly repos?: Readonly<Record<string, RepoWorktreeConfig>> | undefined;
};

const AUTO_CLONE_CANDIDATES = ["node_modules", ".env", ".env.local", ".envrc"] as const;

function cleanRelPaths(arr: unknown): string[] {
	if (!Array.isArray(arr)) return [];
	return arr.filter((p): p is string => typeof p === "string" && p.trim() !== "" && !path.isAbsolute(p));
}

function readGlobalRepoConfig(repoRoot: string, rootDir: string): RepoWorktreeConfig | undefined {
	const globalPath = path.join(rootDir, "config.json");
	if (!existsSync(globalPath)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(globalPath, "utf8")) as GlobalWorktreesConfig;
		const repos = parsed.repos;
		if (!repos || typeof repos !== "object") return undefined;
		const canonRepo = canonicalPath(repoRoot);
		for (const [key, cfg] of Object.entries(repos)) {
			const expanded = key.startsWith("~/") ? path.join(os.homedir(), key.slice(2)) : key;
			if (canonicalPath(expanded) === canonRepo) return cfg;
		}
	} catch {
		// Ignore malformed global config.
	}
	return undefined;
}

/**
 * Resolves bootstrap config for `repoRoot`: prefers global `~/.pi-worktrees/config.json` (zero repo pollution,
 * supports named profiles like `"pages"` vs `"full"`), then optional `<repoRoot>/.pi-worktree.json`, then smart
 * auto-detected ignored paths (`node_modules`, `.env`, `.env.local`, `.envrc`).
 */
export function resolveBootstrapConfig(
	repoRoot: string,
	rootDir = defaultWorktreesRoot(),
	profileId?: string | undefined,
): {
	readonly hasConfig: boolean;
	readonly baseRef: string;
	readonly clone: readonly string[];
	readonly setup?: string | undefined;
	readonly profiles: readonly WorktreeProfileSummary[];
} {
	const globalCfg = readGlobalRepoConfig(repoRoot, rootDir);
	let localCfg: RepoWorktreeConfig | undefined;
	const configPath = path.join(repoRoot, ".pi-worktree.json");
	if (existsSync(configPath)) {
		try {
			localCfg = JSON.parse(readFileSync(configPath, "utf8")) as RepoWorktreeConfig;
		} catch {
			// Ignore malformed local config.
		}
	}

	const merged = globalCfg ?? localCfg;
	if (merged) {
		const profileEntries = merged.profiles ? Object.entries(merged.profiles) : [];
		const profiles: WorktreeProfileSummary[] = profileEntries.map(([id, p]) => ({
			id,
			label: p.label?.trim() || id,
			clone: cleanRelPaths(p.clone),
		}));
		const chosen =
			(profileId && merged.profiles?.[profileId]) ||
			(profileEntries.length > 0 ? profileEntries[0]![1] : undefined);
		const clone = chosen?.clone ? cleanRelPaths(chosen.clone) : cleanRelPaths(merged.clone);
		const setupRaw = chosen?.setup ?? merged.setup;
		return {
			hasConfig: true,
			baseRef: merged.baseRef?.trim() || "origin/main",
			clone,
			...(typeof setupRaw === "string" && setupRaw.trim() !== "" ? { setup: setupRaw.trim() } : {}),
			profiles,
		};
	}

	const detected = AUTO_CLONE_CANDIDATES.filter((rel) => existsSync(path.join(repoRoot, rel)));
	return { hasConfig: false, baseRef: "origin/main", clone: detected, profiles: [] };
}

async function git(cwd: string, args: readonly string[], timeoutMs = 30_000): Promise<string> {
	const { stdout } = await execFileAsync("git", args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
	return stdout.trim();
}

/**
 * Fetches `origin/main` (or configured `baseRef`) with a short timeout so offline / network hiccups gracefully fall
 * back to the last-known `origin/main` ref (or `HEAD` when no `origin` remote exists).
 */
async function resolveStartRef(
	repoRoot: string,
	preferredRef: string,
): Promise<{ readonly ref: string; readonly fetched: boolean }> {
	let fetched = false;
	const slashIdx = preferredRef.indexOf("/");
	if (slashIdx > 0) {
		const remote = preferredRef.slice(0, slashIdx);
		const branch = preferredRef.slice(slashIdx + 1);
		try {
			await git(repoRoot, ["fetch", "--quiet", remote, branch], 8_000);
			fetched = true;
		} catch {
			// Offline or no remote: fall back cleanly to last-known remote tracking ref or HEAD.
		}
	}
	try {
		await git(repoRoot, ["rev-parse", "--verify", "--quiet", `${preferredRef}^{commit}`]);
		return { ref: preferredRef, fetched };
	} catch {
		return { ref: "HEAD", fetched };
	}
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
		return { isGit: false, defaultClonePaths: [], profiles: [], hasConfig: false, worktrees: [] };
	}
	try {
		const repoRoot = await git(targetPath, ["rev-parse", "--show-toplevel"]);
		// If `targetPath` is itself a worktree, resolve the main checkout root via `--git-common-dir`.
		let mainRoot = repoRoot;
		try {
			const commonDir = await git(repoRoot, ["rev-parse", "--git-common-dir"]);
			mainRoot = canonicalPath(path.resolve(repoRoot, commonDir, ".."));
		} catch {
			mainRoot = canonicalPath(repoRoot);
		}
		let branch = "";
		try {
			branch = await git(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
		} catch {
			branch = "HEAD";
		}
		const cfg = resolveBootstrapConfig(mainRoot, rootDir);
		const worktrees = await listWorktrees(mainRoot, rootDir);
		return {
			isGit: true,
			repoRoot: mainRoot,
			branch,
			baseRef: cfg.baseRef,
			defaultClonePaths: [...cfg.clone],
			profiles: [...cfg.profiles],
			hasConfig: cfg.hasConfig,
			worktrees,
		};
	} catch {
		return { isGit: false, defaultClonePaths: [], profiles: [], hasConfig: false, worktrees: [] };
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
	readonly profile?: string | undefined;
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

	const cfg = resolveBootstrapConfig(repoRoot, rootDir, args.profile);
	const start = await resolveStartRef(repoRoot, cfg.baseRef);

	// Optional fast reuse of an existing clean managed worktree for heavy repos.
	if (args.reuseClean) {
		const existing = await listWorktrees(repoRoot, rootDir);
		const reusable = existing.find((w) => w.isManaged && !w.dirty && existsSync(w.path));
		if (reusable) {
			await git(reusable.path, ["checkout", "-b", branchName, start.ref]);
			return {
				path: reusable.path,
				branch: branchName,
				baseRef: start.ref,
				fetched: start.fetched,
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

	await git(repoRoot, ["worktree", "add", "-b", branchName, worktreePath, start.ref]);

	// Fast APFS copy-on-write clone of heavy ignored paths (node_modules, .env, or global config.json profile).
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
		baseRef: start.ref,
		fetched: start.fetched,
		repoRoot,
		cloned,
		reused: false,
		durationMs: Date.now() - startedAt,
	};
}

/** Opens a local folder path in Finder (macOS) or file manager so the user can jump straight to the main checkout. */
export async function openLocalFolder(folderPath: string): Promise<boolean> {
	if (!existsSync(folderPath)) return false;
	try {
		if (process.platform === "darwin") {
			await execFileAsync("open", [folderPath]);
			return true;
		}
		await execFileAsync("xdg-open", [folderPath]);
		return true;
	} catch {
		return false;
	}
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
