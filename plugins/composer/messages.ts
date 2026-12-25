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
	},
	de: {
		placeholder: "Nachricht an Pi…",
		send: "Senden",
		stop: "Stopp",
		attach: "Dateien anhängen",
		uploading: "Wird hochgeladen…",
		close: "Schließen",
	},
});
