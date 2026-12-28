// Renders the unified nteract-Pages-style floating selection toolbar when this plugin is the lowest-order active
// registrant for `sessionKey` (so multiple plugins never render duplicate bars).

import { createPortal } from "@earendil-works/pi-roam/v1/web";
import { Fragment, type MouseEvent as ReactMouseEvent, useSyncExternalStore } from "react";
import {
	getSelectionActions,
	getSelectionBarVersion,
	type SelectionPayload,
	subscribeSelectionBar,
} from "./selection-bar.ts";
import styles from "./selection-bar.module.css";

const VIEWPORT_MARGIN = 12;

function barPosition(rect: SelectionPayload["rect"]): { readonly top: number; readonly left: number } {
	const vw = typeof window === "undefined" ? 1024 : window.innerWidth;
	const center = rect.left + rect.width / 2;
	const left = Math.max(110, Math.min(vw - 110, center));
	const above = rect.top - 40;
	const top = above >= VIEWPORT_MARGIN ? above : rect.bottom + 8;
	return { top, left };
}

export function UnifiedSelectionToolbar({
	ownerId,
	sessionKey,
	payload,
	portalTarget,
}: {
	readonly ownerId: string;
	readonly sessionKey: string;
	readonly payload: SelectionPayload;
	readonly portalTarget: HTMLElement | null;
}) {
	useSyncExternalStore(subscribeSelectionBar, getSelectionBarVersion);
	const actions = getSelectionActions(sessionKey);
	// Only the first registered action in order renders the shared bar so there is strictly one toolbar on screen.
	if (portalTarget === null || actions.length === 0 || actions[0]!.id !== ownerId) return null;

	return createPortal(
		<div
			className={styles.bar}
			data-add-to-chat-ui=""
			data-selection-toolbar=""
			data-threads-ui=""
			onMouseDown={(event: ReactMouseEvent<HTMLDivElement>) => event.preventDefault()}
			role="toolbar"
			style={barPosition(payload.rect)}
		>
			{actions.map((action, idx) => {
				const Icon = action.icon;
				return (
					<Fragment key={action.id}>
						{idx > 0 ? <span aria-hidden="true" className={styles.divider} /> : null}
						<span className={styles.itemWrap}>
							<button
								className={styles.btn}
								data-add-to-chat-trigger={action.id === "add-to-chat" ? "" : undefined}
								data-threads-trigger={action.id === "start-thread" ? "" : undefined}
								onClick={(event) => {
									event.preventDefault();
									event.stopPropagation();
									action.onTrigger(payload);
								}}
								type="button"
							>
								{Icon ? <Icon /> : null}
								{action.label}
							</button>
						</span>
					</Fragment>
				);
			})}
		</div>,
		portalTarget,
	);
}
