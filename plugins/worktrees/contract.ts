// Shared contract for the Worktrees plugin: probing git readiness, creating APFS-cloned worktrees under
// ~/.pi-worktrees (with .metadata_never_index Spotlight exclusion), listing, and force-removing worktrees.

import { arr, bool, int, method, obj, opt, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { worktreesPlugin } from "./plugin.ts";

export const WorktreeInfo = obj({
	path: str(),
	branch: str(),
	head: str(),
	dirty: bool(),
	isManaged: bool(),
	repoRoot: str(),
});
export type WorktreeInfo = Static<typeof WorktreeInfo>;

export const WorktreeProfileSummary = obj({
	id: str(),
	label: str(),
	clone: arr(str()),
});
export type WorktreeProfileSummary = Static<typeof WorktreeProfileSummary>;

export const ProbeResult = obj({
	isGit: bool(),
	repoRoot: opt(str()),
	branch: opt(str()),
	baseRef: opt(str()),
	defaultClonePaths: arr(str()),
	profiles: arr(WorktreeProfileSummary),
	hasConfig: bool(),
	worktrees: arr(WorktreeInfo),
});
export type ProbeResult = Static<typeof ProbeResult>;

export const CreateResult = obj({
	path: str(),
	branch: str(),
	baseRef: str(),
	fetched: bool(),
	repoRoot: str(),
	cloned: arr(str()),
	reused: bool(),
	durationMs: int(),
});
export type CreateResult = Static<typeof CreateResult>;

export const RemoveResult = obj({
	ok: bool(),
	path: str(),
	dirty: bool(),
	error: opt(str()),
});
export type RemoveResult = Static<typeof RemoveResult>;

export const WorktreesService = worktreesPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ actor: str() }),
	state: {},
	methods: {
		probe: method(obj({ path: str({ min: 1, max: 2_000 }) }), ProbeResult),
		create: method(
			obj({
				repoPath: str({ min: 1, max: 2_000 }),
				branch: opt(str({ max: 120 })),
				name: opt(str({ max: 120 })),
				profile: opt(str({ max: 80 })),
				reuseClean: opt(bool()),
			}),
			CreateResult,
		),
		list: method(obj({ repoPath: str({ min: 1, max: 2_000 }) }), obj({ worktrees: arr(WorktreeInfo) })),
		remove: method(obj({ path: str({ min: 1, max: 2_000 }), force: opt(bool()) }), RemoveResult),
		openPath: method(obj({ path: str({ min: 1, max: 2_000 }) }), obj({ ok: bool() })),
	},
});
