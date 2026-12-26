// The texts people read for the Rich Composer plugin.

import { composerPlugin } from "./plugin.ts";

export const messages = composerPlugin.messages({
	en: {
		placeholder: "Message Pi…",
		send: "Send",
		stop: "Stop",
		attach: "Attach files",
		uploading: "Uploading…",
		close: "Close",
		tighten: "Tighten prompt (⌘⇧R)",
		tightenSelection: "Tighten selection (⌘⇧R)",
		tightening: "Tightening…",
		searching: "Searching…",
		nothingFound: "Nothing found",
		prefGroup: "Rich Composer",
		prefRefineTitle: "Prompt refiner model",
		prefRefineHint: "Fast model used when tightening a prompt or selection with ⌘⇧R.",
	},
	de: {
		placeholder: "Nachricht an Pi…",
		send: "Senden",
		stop: "Stopp",
		attach: "Dateien anhängen",
		uploading: "Wird hochgeladen…",
		close: "Schließen",
		tighten: "Prompt straffen (⌘⇧R)",
		tightenSelection: "Auswahl straffen (⌘⇧R)",
		tightening: "Straffe…",
		searching: "Suche…",
		nothingFound: "Nichts gefunden",
		prefGroup: "Rich Composer",
		prefRefineTitle: "Modell zum Prompt-Straffen",
		prefRefineHint: "Schnelles Modell zum Straffen eines Prompts oder einer Auswahl mit ⌘⇧R.",
	},
});
