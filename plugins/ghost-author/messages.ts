// The texts people read for the Ghost Author plugin.

import { ghostAuthorPlugin } from "./plugin.ts";

export const messages = ghostAuthorPlugin.messages({
	en: {
		prefGroup: "Ghost Author",
		prefModelTitle: "Ghost completion model",
		prefModelHint: "Fast model used for personalized inline ghost-text completions in the Wordgard composer (Tab to accept).",
		inspectCommand: "Ghost Author: Inspect last completions",
		inspectTitle: "Ghost Author Inspector",
		inspectEmpty: "No ghost completions recorded yet in this server run.",
		refresh: "Refresh",
		close: "Close",
	},
	de: {
		prefGroup: "Ghost Author",
		prefModelTitle: "Modell für Ghost-Vervollständigungen",
		prefModelHint: "Schnelles Modell für personalisierte Inline-Vorschläge im Wordgard-Composer (Tab zum Übernehmen).",
		inspectCommand: "Ghost Author: Letzte Vorschläge inspizieren",
		inspectTitle: "Ghost Author Inspector",
		inspectEmpty: "Noch keine Ghost-Vorschläge in diesem Serverlauf aufgezeichnet.",
		refresh: "Aktualisieren",
		close: "Schließen",
	},
});
