// Shared selection-toolbar action registry (`globalThis` symbol-keyed so independent plugins like `add-to-chat`,
// `threads`, and external plugins like `personas` compose into ONE unified, hairline-divided nteract-style floating
// toolbar above selected transcript text instead of rendering overlapping pills).

import type { ComponentType } from "react";

export type SelectionRect = {
	readonly top: number;
	readonly bottom: number;
	readonly left: number;
	readonly width: number;
};

export type SelectionPayload = {
	readonly quote: string;
	readonly answerText: string;
	readonly rect: SelectionRect;
	readonly range: Range;
	readonly startEl: Element;
};

export type SelectionBarAction = {
	readonly id: string;
	readonly sessionKey: string;
	readonly label: string;
	readonly icon?: ComponentType | undefined;
	readonly order: number;
	readonly onTrigger: (payload: SelectionPayload) => void;
};

type RegistryState = {
	readonly actions: Map<string, SelectionBarAction>;
	readonly listeners: Set<() => void>;
	version: number;
};

const REGISTRY_KEY = Symbol.for("rgbkrk.selection-bar.v1");

function state(): RegistryState {
	const g = globalThis as Record<symbol, RegistryState | undefined>;
	let s = g[REGISTRY_KEY];
	if (s === undefined) {
		s = { actions: new Map(), listeners: new Set(), version: 0 };
		g[REGISTRY_KEY] = s;
	}
	return s;
}

function notify(): void {
	const s = state();
	s.version += 1;
	for (const fn of s.listeners) fn();
}

/** Registers a selection-bar action for `sessionKey`; returns an unregister function. */
export function registerSelectionAction(action: SelectionBarAction): () => void {
	const key = `${action.sessionKey}::${action.id}`;
	const s = state();
	s.actions.set(key, action);
	notify();
	return () => {
		if (s.actions.get(key) === action) {
			s.actions.delete(key);
			notify();
		}
	};
}

/** Returns all registered actions for `sessionKey`, sorted by `order` then `id`. */
export function getSelectionActions(sessionKey: string): SelectionBarAction[] {
	const out: SelectionBarAction[] = [];
	for (const action of state().actions.values()) {
		if (action.sessionKey === sessionKey) out.push(action);
	}
	out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
	return out;
}

export function subscribeSelectionBar(listener: () => void): () => void {
	const s = state();
	s.listeners.add(listener);
	return () => s.listeners.delete(listener);
}

export function getSelectionBarVersion(): number {
	return state().version;
}
