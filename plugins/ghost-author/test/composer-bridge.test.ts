import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import {
	getRichComposer,
	type RichComposerEvent,
	type RichComposerHandle,
	registerRichComposer,
} from "../../composer/bridge.ts";

describe("ghost-author ↔ composer bridge integration", () => {
	it("registers a RichComposerHandle, exchanges FIM prefix/suffix + ghost text events, and unregisters cleanly", () => {
		const where: MentionWhere = {
			workspace: "01a20000-0000-7000-8000-000000000010" as WorkspaceId,
			session: "01a20000-0000-7000-8000-000000000011" as SessionId,
		};

		const listeners = new Set<(ev: RichComposerEvent) => void>();
		const emit = (ev: RichComposerEvent) => {
			for (const fn of listeners) fn(ev);
		};

		let currentGhost: string | null = null;
		let prefix = "Can you add ";
		let suffix = " to the docs?";

		const handle: RichComposerHandle = {
			focus: () => {},
			isEmpty: () => prefix.length === 0 && suffix.length === 0,
			getTextState: () => ({
				text: `${prefix}${suffix}`,
				prefix,
				suffix,
				caret: prefix.length,
				empty: false,
			}),
			appendDictated: () => true,
			spliceDictated: () => true,
			finishSpan: () => {},
			hasSpan: () => false,
			attachFiles: () => {},
			uploadFile: async () => undefined,
			registerPreviewUrl: () => {},
			setGhostText: (text) => {
				currentGhost = text;
			},
			subscribe: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		};

		const unregister = registerRichComposer(where, handle);
		try {
			const resolved = getRichComposer(where);
			assert.equal(resolved, handle);

			const received: RichComposerEvent[] = [];
			const unsub = resolved.subscribe((ev) => received.push(ev));

			// Simulate a mid-sentence FIM edit in Wordgard and Ghost Author writing ghost text back.
			emit({
				kind: "change",
				text: `${prefix}${suffix}`,
				prefix,
				suffix,
				caret: prefix.length,
				empty: false,
			});
			resolved.setGhostText("a concise example");
			assert.equal(currentGhost, "a concise example");

			// Simulate Tab-accepting ghost text and sending the prompt.
			emit({ kind: "ghost-accept", text: "a concise example" });
			prefix = "Can you add a concise example";
			emit({ kind: "send", text: `${prefix}${suffix}` });

			assert.equal(received.length, 3);
			assert.equal(received[0]?.kind, "change");
			if (received[0]?.kind === "change") {
				assert.equal(received[0].prefix, "Can you add ");
				assert.equal(received[0].suffix, " to the docs?");
			}
			assert.equal(received[1]?.kind, "ghost-accept");
			assert.equal(received[2]?.kind, "send");

			unsub();
		} finally {
			unregister();
		}

		assert.equal(getRichComposer(where), undefined);
	});
});
