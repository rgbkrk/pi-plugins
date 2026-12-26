// The Page Annotate plugin's worker facet: expands a unified Page Annotate mention into BOTH the structured
// numbered notes AND the paired annotated PNG screenshot image block in one `<mention>`.

import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { mentionExpander } from "@earendil-works/pi-roam/v1/worker/mentions";
import { formatPageAnnotationsExpansion, PageAnnotationsMention } from "./contract.ts";

const MAX_SCREENSHOT_BYTES = 20 * 1024 * 1024;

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
						const opened = await env.openBinaryReader(subject.screenshot.path, undefined, ctx);
						if (opened.ok) {
							const reader = opened.value;
							try {
								const info = await reader.info(ctx);
								if (info.ok && info.value.size > 0 && info.value.size <= MAX_SCREENSHOT_BYTES) {
									const bytes = await reader.read(0, info.value.size, ctx);
									if (bytes.ok) {
										content.push({
											type: "image",
											data: Buffer.from(bytes.value).toString("base64"),
											mimeType: "image/png",
										});
									}
								}
							} finally {
								await reader.close(ctx);
							}
						}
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
