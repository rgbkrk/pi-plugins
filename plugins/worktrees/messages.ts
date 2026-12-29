// The texts people read for the Worktrees plugin.

import { worktreesPlugin } from "./plugin.ts";

export const messages = worktreesPlugin.messages({
	en: {
		newSessionHere: "New session in this project",
		newWorktree: "New worktree",
		notGitRepo: "Not a git repository",
		branchPlaceholder: "Optional branch name (auto if blank)",
		worktreeLabel: "Worktree",
		dirty: "dirty",
		openMain: "Main checkout",
		removeWorktree: "Remove worktree",
		confirmDiscard: "Discard changes & remove",
		removing: "Removing…",
		removed: "Worktree removed",
	},
	de: {
		newSessionHere: "Neue Sitzung in diesem Projekt",
		newWorktree: "Neuer Worktree",
		notGitRepo: "Kein Git-Repository",
		branchPlaceholder: "Optionaler Branch-Name",
		worktreeLabel: "Worktree",
		dirty: "geändert",
		openMain: "Haupt-Checkout",
		removeWorktree: "Worktree entfernen",
		confirmDiscard: "Änderungen verwerfen & entfernen",
		removing: "Entferne…",
		removed: "Worktree entfernt",
	},
});
