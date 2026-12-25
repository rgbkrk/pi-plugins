import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import {
	formatPageAnnotationsExpansion,
	formatPageAnnotationsLabel,
	PageAnnotationsSubject,
} from "../contract.ts";

describe("page annotations contract", () => {
	it("validates structured page annotations", () => {
		const subject = {
			items: [
				{ number: 1, kind: "box", note: "Crisp hierarchy", target: "header" },
				{ number: 2, kind: "arrow", note: "Too cramped", target: "button[data-composer-send]" },
			],
			summary: "",
		};
		assert.equal(checkValue(PageAnnotationsSubject, subject), undefined);
	});

	it("formats concise chip labels and structured agent expansion", () => {
		const items = [
			{ number: 1, kind: "box" as const, note: "Love this spacing", target: "article" },
			{ number: 2, kind: "pin" as const, note: "Contrast is low", target: "footer" },
		];
		assert.equal(formatPageAnnotationsLabel(items), "2 page annotations");
		const expanded = formatPageAnnotationsExpansion({ items, summary: "" });
		assert.match(expanded, /1\. Love this spacing \[UI element: article\]/);
		assert.match(expanded, /2\. Contrast is low \[UI element: footer\]/);
	});
});
