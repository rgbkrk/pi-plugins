// The texts people read for the Add to chat plugin.

import { addToChatPlugin } from "./plugin.ts";

export const messages = addToChatPlugin.messages({
	en: {
		annotationTitle: "Annotation",
		describeAnnotation: "annotation",
		addToChat: "Add to chat",
		placeholder: "Reply, question, or note…",
		add: "Add",
		cancel: "Cancel",
		close: "Close",
		selectedText: "Selected text",
		noteLabel: "Annotation note",
		shortcutHint: "Enter to add · Shift+Enter for newline",
	},
	de: {
		annotationTitle: "Anmerkung",
		describeAnnotation: "Anmerkung",
		addToChat: "Zum Chat hinzufügen",
		placeholder: "Antwort, Frage oder Notiz…",
		add: "Hinzufügen",
		cancel: "Abbrechen",
		close: "Schließen",
		selectedText: "Ausgewählter Text",
		noteLabel: "Anmerkung",
		shortcutHint: "Enter zum Hinzufügen · Shift+Enter für Zeilenumbruch",
	},
});
