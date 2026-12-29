// Server facet for `rgbkrk.worktrees`: serves `WorktreesService` to both signed-in people and agents.

import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { WorktreesService } from "./contract.ts";
import { createWorktree, listWorktrees, openLocalFolder, probeRepo, removeWorktree } from "./git.ts";

const DENIED = deny("worktrees: only a signed-in person or agent may manage worktrees");

export default defineFacet((host) => {
	host.serve(
		WorktreesService,
		() => ({
			probe: async ({ path }) => probeRepo(path),
			create: async (args) => createWorktree(args),
			list: async ({ repoPath }) => ({ worktrees: await listWorktrees(repoPath) }),
			remove: async ({ path, force }) => removeWorktree({ path, force }),
			openPath: async ({ path }) => ({ ok: await openLocalFolder(path) }),
		}),
		{
			admit: (_params, principal) => {
				if (principal.kind === "person") return constant(allow({ actor: `person:${principal.person}` }));
				if (principal.kind === "worker" || principal.kind === "server") {
					return constant(allow({ actor: principal.kind }));
				}
				return constant(DENIED);
			},
		},
	);
});
