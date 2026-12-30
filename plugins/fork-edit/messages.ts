// The texts people read for the Fork & Edit plugin.

import { forkEditPlugin } from "./plugin.ts";

export const messages = forkEditPlugin.messages({
	en: {
		paneTitle: "Fork & Edit",
		openCommand: "Fork & Edit: Edit history and fork session",
		menuItem: "Fork & edit history",
		forkButton: "Fork with edits",
		forking: "Forking…",
		refresh: "Refresh",
		throughHere: "Fork through here",
		clearCutoff: "Clear cutoff",
		thinkingLabel: "Thinking",
		messageLabel: "Message",
		empty: "No editable turns found in this session yet.",
		loading: "Loading session history…",
	},
	de: {
		paneTitle: "Fork & Edit",
		openCommand: "Fork & Edit: Verlauf bearbeiten und Sitzung forken",
		menuItem: "Verlauf forken & bearbeiten",
		forkButton: "Mit Änderungen forken",
		forking: "Forke…",
		refresh: "Aktualisieren",
		throughHere: "Bis hier forken",
		clearCutoff: "Grenze entfernen",
		thinkingLabel: "Gedanken",
		messageLabel: "Nachricht",
		empty: "Noch keine bearbeitbaren Nachrichten in dieser Sitzung.",
		loading: "Lade Sitzungsverlauf…",
	},
});
