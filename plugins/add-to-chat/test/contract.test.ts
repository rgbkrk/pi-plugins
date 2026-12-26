import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import {
	AnnotationSubject,
	formatAnnotationExpansion,
	formatAnnotationLabel,
	formatContextBadge,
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

	it("formats contextual code-block and tool-output annotations with language, line numbers, and fenced blocks", () => {
		const codeSub = {
			quote: "const x = 1;\nreturn x;",
			note: "inline this",
			source: "code" as const,
			language: "ts",
			lineStart: 12,
			lineEnd: 13,
		};
		assert.equal(checkValue(AnnotationSubject, codeSub), undefined);
		assert.equal(formatContextBadge(codeSub), "ts:L12-13");
		assert.match(formatAnnotationLabel(codeSub.quote, codeSub.note, codeSub), /^\[ts:L12-13\]/);
		const expanded = formatAnnotationExpansion(codeSub);
		assert.match(expanded, /Selected from code block \(language: ts, lines 12-13\):/);
		assert.match(expanded, /```ts\nconst x = 1;\nreturn x;\n```/);

		const toolSub = {
			quote: "npm ERR! missing script",
			note: "add this script",
			source: "tool" as const,
			tool: "bash",
			lineStart: 4,
			lineEnd: 4,
		};
		assert.equal(formatContextBadge(toolSub), "bash:L4");
		assert.match(formatAnnotationExpansion(toolSub), /Selected from tool output \(tool: bash, line 4\):/);
	});

	it("normalizes whitespace and truncates cleanly", () => {
		assert.equal(singleLine("  a\n\tb   c  "), "a b c");
		assert.equal(truncate("abcdef", 4), "abc…");
		assert.equal(truncate("abc", 4), "abc");
	});
});
