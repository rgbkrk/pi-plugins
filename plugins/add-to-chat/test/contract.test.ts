import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import {
	AnnotationSubject,
	formatAnnotationExpansion,
	formatAnnotationLabel,
	singleLine,
	truncate,
} from "../contract.ts";

describe("annotation contract helpers", () => {
	it("validates annotation subjects", () => {
		assert.equal(checkValue(AnnotationSubject, { quote: "hello", note: "why?" }), undefined);
		assert.equal(checkValue(AnnotationSubject, { quote: "hello", note: "" }), undefined);
		assert.notEqual(checkValue(AnnotationSubject, { quote: "", note: "why?" }), undefined);
	});

	it("formats concise chip labels", () => {
		assert.equal(formatAnnotationLabel("hello\nworld", ""), "“hello world”");
		assert.equal(formatAnnotationLabel("short quote", "what does this mean?"), "“short quote” — what does this mean?");
	});

	it("formats structured expansion text for the agent", () => {
		const withNote = formatAnnotationExpansion({ quote: "line one\nline two", note: "Can we simplify this?" });
		assert.equal(
			withNote,
			"Selected from assistant message:\n> line one\n> line two\n\nAnnotation:\nCan we simplify this?",
		);
		const withoutNote = formatAnnotationExpansion({ quote: "line one", note: "   " });
		assert.equal(withoutNote, "Selected from assistant message:\n> line one");
	});

	it("normalizes whitespace and truncates cleanly", () => {
		assert.equal(singleLine("  a\n\tb   c  "), "a b c");
		assert.equal(truncate("abcdef", 4), "abc…");
		assert.equal(truncate("abc", 4), "abc");
	});
});
