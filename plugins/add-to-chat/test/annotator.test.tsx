import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import type { ComposerSegment } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { AnnotationMention } from "../contract.ts";
import addToChatWeb, { SelectionAnnotator } from "../web.tsx";

describe("SelectionAnnotator", () => {
	it("shows Add to chat on assistant text selection, opens inline composer, and inserts an annotation chip", async () => {
		const inserted: (string | readonly ComposerSegment[])[] = [];
		const session = sessionOf("01a20000-0000-7000-8000-000000000001");
		const where = { workspace: session, session };

		const page = await pageStandIns({ plugins: [addToChatWeb] });
		try {
			page.render(
				<div data-attach-drop="">
					<article data-transcript-answer="final">
						<p>Here is a detailed explanation of the cache invalidation strategy.</p>
					</article>
					<SelectionAnnotator
						focus={() => {}}
						insert={(value) => {
							inserted.push(value);
						}}
						where={where}
					/>
				</div>,
			);

			const paragraph = document.querySelector("[data-transcript-answer] p");
			assert.ok(paragraph?.firstChild, "expected assistant paragraph text node");

			const range = document.createRange();
			range.setStart(paragraph.firstChild, 10);
			range.setEnd(paragraph.firstChild, 30);
			range.getBoundingClientRect = () =>
				({
					top: 120,
					bottom: 140,
					left: 100,
					right: 260,
					width: 160,
					height: 20,
					x: 100,
					y: 120,
					toJSON: () => ({}),
				}) as DOMRect;

			const selection = window.getSelection();
			assert.ok(selection);
			selection.removeAllRanges();
			selection.addRange(range);
			fireEvent(document, new Event("selectionchange"));

			const trigger = await waitFor(() => {
				const el = document.querySelector("[data-add-to-chat-trigger]");
				assert.ok(el, "expected floating Add to chat button");
				return el as HTMLButtonElement;
			});

			const user = userEvent.setup({ document });
			await user.click(trigger);

			const input = await waitFor(() => {
				const el = document.querySelector("[data-add-to-chat-input]");
				assert.ok(el, "expected inline composer input");
				return el as HTMLTextAreaElement;
			});

			await user.type(input, "What about stale-while-revalidate?");
			const submit = document.querySelector("[data-add-to-chat-submit]") as HTMLButtonElement;
			assert.ok(submit);
			await user.click(submit);

			assert.equal(inserted.length, 1);
			const segments = inserted[0];
			assert.ok(Array.isArray(segments));
			assert.equal(segments.length, 1);
			const chip = segments[0];
			assert.equal(typeof chip, "object");
			assert.equal(chip.kind, "mention");
			assert.equal(chip.type, AnnotationMention.name);
			assert.deepEqual(chip.subject, {
				quote: "detailed explanation",
				note: "What about stale-while-revalidate?",
			});
		} finally {
			await page.close();
		}
	});
});
