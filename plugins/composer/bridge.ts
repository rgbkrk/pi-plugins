// Cross-plugin bridge for the Wordgard Rich Composer (`globalThis` symbol registry so sibling plugins like
// `rgbkrk.voice` and `rgbkrk.page-annotate` can perform atomic range splices, polish shimmer flashes, and file
// attachments without hard-coupling plugin load order).

import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";

export type RichComposerEvent =
	| {
			readonly kind: "change";
			readonly text: string;
			readonly prefix: string;
			readonly suffix: string;
			readonly caret: number;
			readonly empty: boolean;
	  }
	| { readonly kind: "send"; readonly text: string }
	| { readonly kind: "ghost-accept"; readonly text: string };

export type RichComposerHandle = {
	/** Appends streamed dictated text into tracked span `spanId` (creating it at caret if new) with `DictatedMark`. */
	readonly appendDictated: (spanId: string, text: string) => boolean;
	/**
	 * Atomically replaces the mapped range of `spanId` with polished text (carrying `DictatedMark`) without moving
	 * the user's cursor elsewhere in the document, optionally flashing the exact refined span.
	 */
	readonly spliceDictated: (spanId: string, text: string, options?: { readonly flash?: boolean }) => boolean;
	/** Ends tracking for `spanId` (leaving its text intact in the document). */
	readonly finishSpan: (spanId: string) => void;
	/** Whether `spanId` is still present in the document (false if the user sent or cleared the composer). */
	readonly hasSpan: (spanId: string) => boolean;
	/** Whether the composer document is currently empty. */
	readonly isEmpty: () => boolean;
	/** Current plain text, prefix before caret, suffix after caret, and caret position of the composer. */
	readonly getTextState: () => {
		readonly text: string;
		readonly prefix: string;
		readonly suffix: string;
		readonly caret: number;
		readonly empty: boolean;
	};
	/** Shows (or clears with `null`) faint inline ghost text at the current caret (accepted with `Tab`). */
	readonly setGhostText: (text: string | null) => void;
	/** Subscribes to composer edits, sends, and ghost-text accepts; returns an unsubscribe function. */
	readonly subscribe: (listener: (event: RichComposerEvent) => void) => () => void;
	/** Uploads `files` via Pi Roam's `attach` parts and inserts their mention chips at the caret. */
	readonly attachFiles: (files: readonly File[]) => void;
	/** Uploads a single file via Pi Roam's `attach` parts and returns its `{ machine, path }` without inserting a chip. */
	readonly uploadFile: (file: File) => Promise<{ readonly machine: string; readonly path: string } | undefined>;
	/** Registers a local preview object URL for a chip `id` (e.g. a unified Page Annotate chip's screenshot). */
	readonly registerPreviewUrl: (chipId: string, url: string) => void;
	/** Focuses the Wordgard editor. */
	readonly focus: () => void;
};

const REGISTRY_KEY = Symbol.for("rgbkrk.composer.bridge.v1");

function registry(): Map<string, RichComposerHandle> {
	const g = globalThis as Record<symbol, Map<string, RichComposerHandle> | undefined>;
	let map = g[REGISTRY_KEY];
	if (map === undefined) {
		map = new Map();
		g[REGISTRY_KEY] = map;
	}
	return map;
}

export function composerWhereKey(where: MentionWhere): string {
	return `${where.workspace}:${where.session ?? ""}:${where.conversation ?? ""}`;
}

export function registerRichComposer(where: MentionWhere, handle: RichComposerHandle): () => void {
	const key = composerWhereKey(where);
	const map = registry();
	map.set(key, handle);
	return () => {
		if (map.get(key) === handle) map.delete(key);
	};
}

export function getRichComposer(where: MentionWhere): RichComposerHandle | undefined {
	return registry().get(composerWhereKey(where));
}
