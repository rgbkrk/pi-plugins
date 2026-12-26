// The Page Annotate plugin's worker facet: expands a unified Page Annotate mention into BOTH the structured
// numbered notes AND the paired annotated PNG screenshot image block in one `<mention>`.

import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { mentionExpander } from "@earendil-works/pi-roam/v1/worker/mentions";
import { formatPageAnnotationsExpansion, PageAnnotationsMention } from "./contract.ts";

export default defineFacet((_host, self) => {
	mentionExpander(self, PageAnnotationsMention, {
		ids: (subject) =>
			subject.screenshot
				? [
						["machine", subject.screenshot.machine],
						["path", subject.screenshot.path],
					]
				: [],
		available: () => ({ kind: "readable" }),
		expand: async (subject, at, _budget, ctx) => {
			const content: (TextContent | ImageContent)[] = [
				{
					type: "text",
					text: formatPageAnnotationsExpansion(subject),
				},
			];

			if (subject.screenshot) {
				try {
					const toolsAt = await at.tools(ctx);
					const env =
						toolsAt && toolsAt.location.machine === subject.screenshot.machine
							? toolsAt.env
							: await at.envAt({ machine: subject.screenshot.machine as MachineId, folder: "/" }, ctx);
					if (env) {
						const bytes = await env.readFile(subject.screenshot.path);
						content.push({
							type: "image",
							data: Buffer.from(bytes).toString("base64"),
							mimeType: "image/png",
						});
					}
				} catch {
					// If screenshot bytes can't be read, the structured notes still expand cleanly.
				}
			}

			return {
				kind: "expanded",
				attributes: [],
				content,
			};
		},
	});
});
