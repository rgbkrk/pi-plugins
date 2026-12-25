// The texts people read for the Voice plugin.

import { voicePlugin } from "./plugin.ts";

export const messages = voicePlugin.messages({
	en: {
		dictate: "Dictate (Voice)",
		stopRecording: "Stop recording & transcribe",
		transcribing: "Transcribing…",
		polishing: "Polishing…",
		readAloud: "Read aloud",
		speaking: "Sent to voice daemon",
		micUnavailable: "Microphone is not available in this browser.",
		noSpeech: "No speech detected.",
		transcriptTitle: "Voice transcript",
		transcriptDescribe: "voice transcript",
		close: "Close",
		prefGroup: "Voice",
		prefPolishTitle: "Dictation polish model",
		prefPolishHint: "Model used to clean up voice dictation (with audio when supported) after you hit Stop.",
	},
	de: {
		dictate: "Diktieren (Stimme)",
		stopRecording: "Aufnahme stoppen & transkribieren",
		transcribing: "Transkribiere…",
		polishing: "Verfeinere…",
		readAloud: "Vorlesen",
		speaking: "An Voice-Daemon gesendet",
		micUnavailable: "Mikrofon ist in diesem Browser nicht verfügbar.",
		noSpeech: "Keine Sprache erkannt.",
		transcriptTitle: "Sprachtranskript",
		transcriptDescribe: "Sprachtranskript",
		close: "Schließen",
		prefGroup: "Stimme",
		prefPolishTitle: "Modell zur Diktat-Verfeinerung",
		prefPolishHint: "Modell zum Bereinigen des Diktats (mit Audio falls unterstützt) nach dem Stoppen.",
	},
});
