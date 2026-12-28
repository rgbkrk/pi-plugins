// Compact Wordgard rich-text input reused by inline popovers (Add to chat, Start thread): supports Markdown input
// rules (`**bold**`, `*italic*`, `` `code` ``, ```lang blocks), undo/redo history, Enter-to-submit, Shift+Enter
// newline, and Esc-to-cancel without native <textarea> chrome.

import { useEffect, useRef } from "react";
import { KeyBinding, placeholder as wgPlaceholder, Wordgard } from "wordgard/editor";
import { history } from "wordgard/history";
import { GardState } from "wordgard/state";
import { composerSchemaExtensions, docToSendParts } from "../composer/schema.ts";
import styles from "./mini-wordgard.module.css";

function serializeDoc(state: GardState): string {
	return docToSendParts(state.doc)
		.map((part) => (typeof part === "string" ? part : ""))
		.join("");
}

export function MiniWordgardEditor({
	placeholder,
	ariaLabel,
	autoFocus = true,
	onChange,
	onSubmit,
	onCancel,
}: {
	readonly placeholder: string;
	readonly ariaLabel: string;
	readonly autoFocus?: boolean;
	readonly onChange: (markdown: string) => void;
	readonly onSubmit: () => void;
	readonly onCancel: () => void;
}) {
	const hostRef = useRef<HTMLDivElement>(null);
	const callbacksRef = useRef({ onChange, onSubmit, onCancel });
	callbacksRef.current = { onChange, onSubmit, onCancel };

	useEffect(() => {
		const el = hostRef.current;
		if (el === null) return;

		const enterKey = KeyBinding.of({
			key: "Enter",
			run: () => {
				callbacksRef.current.onSubmit();
				return true;
			},
		});
		const escKey = KeyBinding.of({
			key: "Escape",
			run: () => {
				callbacksRef.current.onCancel();
				return true;
			},
		});
		const updateListener = Wordgard.updateListener.of((update) => {
			if (update.docChanged) {
				callbacksRef.current.onChange(serializeDoc(update.state));
			}
		});

		const state = GardState.create({
			config: [
				...composerSchemaExtensions(),
				history(),
				wgPlaceholder(placeholder),
				enterKey,
				escKey,
				updateListener,
			],
		});

		const wg = Wordgard.create({ state, parent: el });

		if (autoFocus) {
			window.requestAnimationFrame(() => wg.focus());
		}

		return () => {
			wg.dom.remove();
		};
	}, [placeholder, autoFocus]);

	return <div aria-label={ariaLabel} className={styles.frame} ref={hostRef} />;
}
