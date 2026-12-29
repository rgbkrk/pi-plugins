import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createWorktree, listWorktrees, probeRepo, removeWorktree, slugifyBranch } from "../git.ts";

function initTempGitRepo(): { repoDir: string; wtRoot: string; cleanup: () => void } {
	const base = mkdtempSync(path.join(os.tmpdir(), "pi-worktrees-test-"));
	const repoDir = path.join(base, "demo-repo");
	const wtRoot = path.join(base, "wt-root");
	mkdirSync(repoDir, { recursive: true });

	execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
	execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
	execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
	writeFileSync(path.join(repoDir, ".gitignore"), "node_modules/\n.env\n", "utf8");
	writeFileSync(path.join(repoDir, "README.md"), "# Demo\n", "utf8");
	execFileSync("git", ["add", ".gitignore", "README.md"], { cwd: repoDir });
	execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

	// Ignored heavy/env artifacts that should be APFS CoW cloned into worktrees.
	mkdirSync(path.join(repoDir, "node_modules", "pkg"), { recursive: true });
	writeFileSync(path.join(repoDir, "node_modules", "pkg", "index.js"), "export const ok = true;\n", "utf8");
	writeFileSync(path.join(repoDir, ".env"), "SECRET=local\n", "utf8");

	return {
		repoDir,
		wtRoot,
		cleanup: () => rmSync(base, { recursive: true, force: true }),
	};
}

describe("rgbkrk.worktrees git + APFS bootstrap", () => {
	it("slugifies branch names cleanly", () => {
		assert.equal(slugifyBranch("Fix Pages / Worktree!"), "fix-pages-/-worktree");
	});

	it("probes non-git and git directories, creates APFS-cloned worktrees with Spotlight exclusion, and force-removes dirty ones", async () => {
		const nonGit = mkdtempSync(path.join(os.tmpdir(), "pi-nongit-"));
		const { repoDir, wtRoot, cleanup } = initTempGitRepo();
		try {
			const notGit = await probeRepo(nonGit, wtRoot);
			assert.equal(notGit.isGit, false);

			const probed = await probeRepo(repoDir, wtRoot);
			assert.equal(probed.isGit, true);
			assert.equal(probed.branch, "main");
			assert.ok(probed.defaultClonePaths.includes("node_modules"));
			assert.ok(probed.defaultClonePaths.includes(".env"));

			const created = await createWorktree({
				repoPath: repoDir,
				branch: "feat/pages-fast",
				rootDir: wtRoot,
			});
			assert.equal(created.branch, "feat/pages-fast");
			assert.equal(created.reused, false);
			assert.ok(existsSync(path.join(wtRoot, ".metadata_never_index")));
			assert.ok(existsSync(path.join(wtRoot, ".noindex")));
			assert.equal(readFileSync(path.join(created.path, ".env"), "utf8"), "SECRET=local\n");
			assert.ok(existsSync(path.join(created.path, "node_modules", "pkg", "index.js")));
			assert.ok(created.cloned.includes("node_modules"));
			assert.ok(created.cloned.includes(".env"));

			// Make the worktree dirty, verify safe refusal without force, then force-discard cleanly.
			writeFileSync(path.join(created.path, "README.md"), "# Modified\n", "utf8");
			const listed = await listWorktrees(repoDir, wtRoot);
			const wt = listed.find((w) => w.path === created.path);
			assert.ok(wt);
			assert.equal(wt.isManaged, true);
			assert.equal(wt.dirty, true);

			const refused = await removeWorktree({ path: created.path, force: false, rootDir: wtRoot });
			assert.equal(refused.ok, false);
			assert.equal(refused.dirty, true);

			const forced = await removeWorktree({ path: created.path, force: true, rootDir: wtRoot });
			assert.equal(forced.ok, true);
			assert.equal(existsSync(created.path), false);
		} finally {
			rmSync(nonGit, { recursive: true, force: true });
			cleanup();
		}
	});
});
