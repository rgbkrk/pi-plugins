import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { Leaf, Mark } from "wordgard/doc";
import { KeyBinding, placeholder as wgPlaceholder, Wordgard } from "wordgard/editor";
import { history } from "wordgard/history";
import { GardSelection, GardState } from "wordgard/state";
import {
	composerSchemaExtensions,
	DictatedMark,
	docToSendParts,
	isDocEmpty,
	MentionLeaf,
	setFlashRanges,
	trackedSpansField,
	trackSpanEffect,
} from "../schema.ts";

describe("Wordgard editor mount in DOM", () => {
	it("mounts Wordgard.create, accepts edits, splices dictated spans, and flashes range decorations", () => {
		const dom = new JSDOM("<!doctype html><html><body><div id='mount'></div></body></html>", {
			url: "http://localhost/",
			pretendToBeVisual: true,
		});
		const saved = new Map<string, PropertyDescriptor | undefined>();
		for (const name of [
			"window",
			"document",
			"Node",
			"Element",
			"HTMLElement",
			"SVGElement",
			"Text",
			"Range",
			"Selection",
			"DocumentFragment",
			"MutationObserver",
			"getComputedStyle",
			"requestAnimationFrame",
			"cancelAnimationFrame",
			"customElements",
			"Event",
			"CustomEvent",
		]) {
			saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
			Object.defineProperty(globalThis, name, {
				configurable: true,
				value: (dom.window as unknown as Record<string, unknown>)[name],
			});
		}

		try {
			// jsdom doesn't implement DOMRect or layout geometry on Range; stub minimal rects for Wordgard's CursorLayer.
			class FakeDOMRect {
				x: number;
				y: number;
				width: number;
				height: number;
				top: number;
				left: number;
				right: number;
				bottom: number;
				constructor(x = 0, y = 0, width = 8, height = 16) {
					this.x = x;
					this.y = y;
					this.width = width;
					this.height = height;
					this.top = y;
					this.left = x;
					this.right = x + width;
					this.bottom = y + height;
				}
			}
			saved.set("DOMRect", Object.getOwnPropertyDescriptor(globalThis, "DOMRect"));
			(globalThis as unknown as Record<string, unknown>).DOMRect = FakeDOMRect;
			const fakeRect = new FakeDOMRect();
			(dom.window.Range.prototype as unknown as Record<string, unknown>).getClientRects = () => [fakeRect];
			(dom.window.Range.prototype as unknown as Record<string, unknown>).getBoundingClientRect = () => fakeRect;

			const mount = dom.window.document.getElementById("mount");
			assert.ok(mount);

			const state = GardState.create({
				config: [
					...composerSchemaExtensions(),
					history(),
					wgPlaceholder("Message Pi…"),
					KeyBinding.of({ key: "Enter", run: () => true }),
				],
			});

			const wg = Wordgard.create({ state, parent: mount });
			try {
				assert.equal(isDocEmpty(wg.state.doc), true);

				// Append dictated span
				const marks = DictatedMark.addToSet(Mark.none);
				wg.dispatch({
					changes: { from: 1, to: 1, insert: [Leaf.text("rough whisper text", marks)] },
					selection: GardSelection.Text.create({ anchor: 19 }),
					effects: [trackSpanEffect.of({ kind: "set", id: "s1", from: 1, to: 19 })],
				});
				wg.flush();
				assert.equal(isDocEmpty(wg.state.doc), false);

				// Atomic splice + flash decoration
				const span = wg.state.field(trackedSpansField).get("s1");
				assert.ok(span);
				wg.dispatch({
					changes: { from: span.from, to: span.to, insert: [Leaf.text("polished text", marks)] },
					effects: [
						trackSpanEffect.of({ kind: "set", id: "s1", from: span.from, to: span.from + 13 }),
						setFlashRanges.of([{ from: span.from, to: span.from + 8 }]),
					],
				});
				wg.flush();

				const parts = docToSendParts(wg.state.doc);
				assert.deepEqual(parts, ["<transcript>polished text</transcript>"]);
				assert.ok(mount.querySelector("[data-wg-dictated]"), "expected rendered [data-wg-dictated] span");
				assert.ok(mount.querySelector("[data-wg-polished]"), "expected rendered [data-wg-polished] shimmer span");

				// Insert a MentionLeaf chip and flush to DOM (proves mention/file/annotation chips render cleanly!)
				const end = wg.state.doc.length - 1;
				wg.dispatch({
					changes: {
						from: end,
						to: end,
						insert: [
							Leaf.text(" "),
							MentionLeaf.of({
								id: "chip-1",
								type: "rgbkrk.page-annotate.notes" as never,
								subject: { items: [], summary: "" },
								label: "1 page annotation",
							}),
						],
					},
				});
				wg.flush();
				const chipEl = mount.querySelector("[data-wg-mention]");
				assert.ok(chipEl, "expected rendered [data-wg-mention] chip");
				assert.match(chipEl.textContent ?? "", /1 page annotation/, "expected visible label text inside chip");
			} finally {
				wg.dom.remove();
			}
		} finally {
			dom.window.close();
			for (const [key, desc] of saved) {
				if (desc) Object.defineProperty(globalThis, key, desc);
				else delete (globalThis as Record<string, unknown>)[key];
			}
		}
	});
});
