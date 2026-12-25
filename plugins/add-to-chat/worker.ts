// The Add to chat plugin's worker facet: expands annotation mentions into structured context for the agent.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { mentionExpander } from "@earendil-works/pi-roam/v1/worker/mentions";
import { AnnotationMention, formatAnnotationExpansion } from "./contract.ts";

export default defineFacet((_host, self) => {
	mentionExpander(self, AnnotationMention, {
		ids: () => [],
		available: () => ({ kind: "readable" }),
		expand: async (subject) => ({
			kind: "expanded",
			attributes: [],
			content: [
				{
					type: "text",
					text: formatAnnotationExpansion(subject),
				},
			],
		}),
	});
});
