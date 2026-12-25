// The Page Annotate plugin's worker facet: expands UI feedback notes into structured context for the agent.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { mentionExpander } from "@earendil-works/pi-roam/v1/worker/mentions";
import { formatPageAnnotationsExpansion, PageAnnotationsMention } from "./contract.ts";

export default defineFacet((_host, self) => {
	mentionExpander(self, PageAnnotationsMention, {
		ids: () => [],
		available: () => ({ kind: "readable" }),
		expand: async (subject) => ({
			kind: "expanded",
			attributes: [],
			content: [
				{
					type: "text",
					text: formatPageAnnotationsExpansion(subject),
				},
			],
		}),
	});
});
