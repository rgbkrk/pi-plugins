// The Voice plugin's worker facet: expands voice transcript chips into explicit `<transcript>` blocks for the agent
// so models recognize voice-dictated text and don't overindex on minor phonetic slips.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { mentionExpander } from "@earendil-works/pi-roam/v1/worker/mentions";
import { VoiceTranscriptMention } from "./contract.ts";

export default defineFacet((_host, self) => {
	mentionExpander(self, VoiceTranscriptMention, {
		ids: () => [],
		available: () => ({ kind: "readable" }),
		expand: async (subject) => ({
			kind: "expanded",
			attributes: [["source", "voice-dictation"]],
			content: [
				{
					type: "text",
					text: `<transcript>\n${subject.text.trim()}\n</transcript>`,
				},
			],
		}),
	});
});
