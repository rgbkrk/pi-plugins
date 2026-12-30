// The Threads plugin's web facet:
// 1. Floating "Start thread" action on assistant text selection + `⌘K` command to launch from latest response.
// 2. Creates an independent `SessionWorkspace` in the parent session's Project, links it in `ThreadsStore`,
//    delivers the seeded initial prompt via a page-lifetime `ThreadSeedHold`, and opens it in a dockable side pane.
// 3. Dockable `ThreadPane` (`tabs: "each"`) rendering `<Transcript>` + `<SessionComposer>` + "Send to parent draft".
// 4. Parent session discovery strip showing active threads with live `working` / `unread` indicators.

import { Button } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, type SessionId, sessionOf, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ArchiveIcon,
	CallSplitIcon,
	type Command,
	command,
	createPortal,
	LinkIcon,
	pageHold,
	type RouteShape,
	useAction,
	useCommand,
	useHeld,
	useLinks,
	useLocate,
	useMessages,
	useWorkspace,
	plugin as webPlugin,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, type RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useMainConversation, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	type ComposerButtonProps,
	composerPart,
	type Quote,
	SessionComposer,
	type SessionComposerHandle,
	SessionParts,
	type SidePartProps,
	sidePart,
	Transcript,
	TranscriptDock,
	useMarkRead,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { getRichComposer } from "../composer/bridge.ts";
import { MiniWordgardEditor } from "../shared/MiniWordgardEditor.tsx";
import { registerSelectionAction, type SelectionPayload } from "../shared/selection-bar.ts";
import { UnifiedSelectionToolbar } from "../shared/SelectionToolbar.tsx";
import {
	buildThreadSeedMessage,
	formatThreadTitle,
	type ThreadContextMode,
	type ThreadRecord,
	ThreadsStore,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { threadsPlugin } from "./plugin.ts";
import styles from "./threads.module.css";

const NO_READ = [] as const;
const EMPTY_PARAMS = {} as const;
const ACTIVITY_READ = ["activity"] as const;
const AGENT_MODEL_READ = ["model", "settings", "main"] as const;

const threadsWeb = webPlugin("rgbkrk.threads");

/** Dockable side pane keyed by child thread `SessionId` (`tabs: "each"`). */
export const ThreadPane = threadsWeb.sidePart<SessionId>("pane");

const StartThreadCommand: Command = {
	id: threadsPlugin.id("start"),
	title: messages.message("startThreadCommand"),
	icon: CallSplitIcon,
};

const threadRoute: RouteShape<SessionId> = {
	parse: (segments) => {
		const raw = segments[0];
		if (!raw) return undefined;
		return { value: raw as SessionId, inner: segments.slice(1) };
	},
	format: (session) => [session],
};

// --- Page-lifetime first-message delivery for newly created thread sessions ---
type PendingThreadSeed = {
	readonly id: string;
	readonly session: SessionId;
	readonly text: string;
};

let seedQueue: readonly PendingThreadSeed[] = [];
const seedListeners = new Set<() => void>();

function enqueueSeed(entry: PendingThreadSeed): void {
	seedQueue = [...seedQueue, entry];
	for (const fn of seedListeners) fn();
}

function removeSeed(id: string): void {
	seedQueue = seedQueue.filter((e) => e.id !== id);
	for (const fn of seedListeners) fn();
}

function subscribeSeeds(listener: () => void): () => void {
	seedListeners.add(listener);
	return () => seedListeners.delete(listener);
}

function getSeeds(): readonly PendingThreadSeed[] {
	return seedQueue;
}

/** Simple event bus so the parent Threads strip & sidebar nester refresh immediately when a thread changes. */
const threadChangeListeners = new Set<() => void>();
function notifyThreadsChanged(): void {
	for (const fn of threadChangeListeners) fn();
}

/** Active `side.open` callbacks registered by mounted parent sessions + deferred open across navigation. */
const parentSideOpeners = new Map<SessionId, (threadSession: SessionId) => void>();
let pendingOpenThread: { readonly parentSession: SessionId; readonly threadSession: SessionId } | null = null;

function ThreadSeedHold() {
	const items = useSyncExternalStore(subscribeSeeds, getSeeds);
	return (
		<>
			{items.map((item) => (
				<ThreadSeedRunner item={item} key={item.id} />
			))}
			<ThreadsSidebarNester />
		</>
	);
}

type SidebarSlot = { readonly parentSession: SessionId; readonly el: HTMLElement };

/**
 * Keeps Pi Roam's native sidebar clean by hiding loose top-level `Thread: ...` rows and rendering an indented
 * subtree of active threads directly beneath each parent session's sidebar row.
 */
function ThreadsSidebarNester() {
	const links = useLinks();
	const storeHold = useHeld(ThreadsStore, EMPTY_PARAMS, NO_READ);
	const storeAction = useAction(storeHold.kind === "ready" ? storeHold.held : undefined);
	const [threads, setThreads] = useState<readonly ThreadRecord[]>([]);
	const [slots, setSlots] = useState<readonly SidebarSlot[]>([]);

	const latest = useRef({ storeHold, storeAction });
	latest.current = { storeHold, storeAction };

	const refresh = useCallback(async () => {
		const { storeHold: sh, storeAction: sa } = latest.current;
		if (sh.kind !== "ready") return;
		const res = await sa.overlap((ctx) => sh.held.plain.listAll({}, ctx));
		if (res.kind === "done") setThreads(res.value.threads);
	}, []);

	useEffect(() => {
		if (storeHold.kind !== "ready") return;
		void refresh();
		const onChange = () => void refresh();
		threadChangeListeners.add(onChange);
		return () => {
			threadChangeListeners.delete(onChange);
		};
	}, [storeHold.kind, refresh]);

	// Group active threads by parentSession and index all threadSession ids.
	const byParentRef = useRef<Map<SessionId, ThreadRecord[]>>(new Map());
	const threadIdsRef = useRef<Set<string>>(new Set());
	const byParent = new Map<SessionId, ThreadRecord[]>();
	const threadIds = new Set<string>();
	for (const th of threads) {
		threadIds.add(th.threadSession);
		const arr = byParent.get(th.parentSession);
		if (arr) arr.push(th);
		else byParent.set(th.parentSession, [th]);
	}
	byParentRef.current = byParent;
	threadIdsRef.current = threadIds;

	useEffect(() => {
		if (typeof document === "undefined") return;
		const slotMap = new Map<SessionId, HTMLElement>();
		let rafId: number | null = null;

		const rowWrapperOf = (anchor: HTMLAnchorElement): HTMLElement | null => {
			const li = anchor.closest("li");
			if (li instanceof HTMLElement) return li;
			const parent = anchor.parentElement;
			return parent instanceof HTMLElement ? parent : null;
		};

		const sync = () => {
			rafId = null;
			const navs = document.querySelectorAll("nav");
			const hiddenNow = new Set<HTMLElement>();
			const activeParents = new Set<SessionId>();
			const tids = threadIdsRef.current;
			const grouped = byParentRef.current;

			for (const nav of navs) {
				const anchors = nav.querySelectorAll<HTMLAnchorElement>("a[href]");
				for (const a of anchors) {
					const href = a.getAttribute("href") ?? "";
					// 1. Hide loose top-level thread rows.
					let isThread = false;
					for (const tid of tids) {
						if (href.includes(tid)) {
							isThread = true;
							break;
						}
					}
					if (isThread) {
						const rowEl = rowWrapperOf(a);
						if (rowEl) {
							rowEl.setAttribute("data-rgbkrk-thread-hidden", "1");
							hiddenNow.add(rowEl);
						}
						continue;
					}

					// 2. Attach an indented slot right after each parent session row that has active threads.
					for (const parentId of grouped.keys()) {
						if (!href.includes(parentId)) continue;
						const rowEl = rowWrapperOf(a);
						if (!rowEl || !rowEl.parentElement) continue;
						activeParents.add(parentId);
						let slot = slotMap.get(parentId);
						if (!slot || !slot.isConnected) {
							slot = document.createElement("div");
							slot.setAttribute("data-rgbkrk-thread-slot", parentId);
							slotMap.set(parentId, slot);
						}
						// Match the parent session row's actual text inset (handles root vs. nested project folders).
						const aRect = a.getBoundingClientRect();
						const rowRect = rowEl.getBoundingClientRect();
						const aPad = Number.parseFloat(window.getComputedStyle(a).paddingInlineStart) || 12;
						const indentPx = Math.max(14, Math.round(aRect.left - rowRect.left + aPad + 4));
						slot.style.setProperty("--thread-indent", `${indentPx}px`);
						if (rowEl.nextElementSibling !== slot) {
							rowEl.insertAdjacentElement("afterend", slot);
						}
						break;
					}
				}
			}

			// Unhide rows that are no longer active threads.
			for (const prev of document.querySelectorAll<HTMLElement>("[data-rgbkrk-thread-hidden='1']")) {
				if (!hiddenNow.has(prev)) prev.removeAttribute("data-rgbkrk-thread-hidden");
			}

			// Remove stale slots whose parent is no longer in the sidebar or has no active threads.
			for (const [pid, slot] of slotMap.entries()) {
				if (!activeParents.has(pid)) {
					slot.remove();
					slotMap.delete(pid);
				}
			}

			setSlots((prev) => {
				const next: SidebarSlot[] = [];
				for (const [parentSession, el] of slotMap.entries()) {
					next.push({ parentSession, el });
				}
				if (
					prev.length === next.length &&
					prev.every((p, i) => p.parentSession === next[i]!.parentSession && p.el === next[i]!.el)
				) {
					return prev;
				}
				return next;
			});
		};

		const schedule = () => {
			if (rafId !== null) return;
			rafId = window.requestAnimationFrame(sync);
		};

		sync();
		const observer = new MutationObserver(schedule);
		observer.observe(document.body, { childList: true, subtree: true });

		return () => {
			observer.disconnect();
			if (rafId !== null) window.cancelAnimationFrame(rafId);
			for (const el of document.querySelectorAll<HTMLElement>("[data-rgbkrk-thread-hidden='1']")) {
				el.removeAttribute("data-rgbkrk-thread-hidden");
			}
			for (const slot of slotMap.values()) slot.remove();
			slotMap.clear();
		};
	}, [threads]);

	const openNested = useCallback(
		(parentSession: SessionId, threadSession: SessionId) => {
			const openHere = parentSideOpeners.get(parentSession);
			if (openHere) {
				openHere(threadSession);
				return;
			}
			pendingOpenThread = { parentSession, threadSession };
			links.open({ kind: "workspace", workspace: parentSession });
		},
		[links],
	);

	return (
		<>
			{slots.map((slot) => {
				const list = byParent.get(slot.parentSession);
				if (!list || list.length === 0) return null;
				return createPortal(
					<div className={styles.railGroup} data-threads-rail-group={slot.parentSession}>
						{list.map((thread) => (
							<SidebarThreadItem
								key={thread.id}
								onArchive={async () => {
									if (storeHold.kind !== "ready") return;
									const sh = storeHold.held;
									await storeAction.overlap((ctx) => sh.plain.archive({ id: thread.id, archived: true }, ctx));
									notifyThreadsChanged();
								}}
								onOpen={() => openNested(slot.parentSession, thread.threadSession)}
								thread={thread}
							/>
						))}
					</div>,
					slot.el,
				);
			})}
		</>
	);
}

function SidebarThreadItem({
	thread,
	onOpen,
	onArchive,
}: {
	readonly thread: ThreadRecord;
	readonly onOpen: () => void;
	readonly onArchive: () => Promise<void>;
}) {
	const { t } = useMessages(messages);
	const ws = useWorkspace(thread.threadSession, ACTIVITY_READ);
	const located = useLocate({ kind: "workspace", workspace: thread.threadSession });
	const parentPlace =
		located.kind === "ready" ? (located.path[located.path.length - 2]?.workspace ?? PI_WORKSPACE) : undefined;
	const parentHold = useWorkspace(parentPlace, NO_READ);
	const parentAction = useAction(parentHold.kind === "ready" ? parentHold.held : undefined);

	const activity = ws.kind === "ready" ? (ws.held.data.activity as { attention?: string } | undefined) : undefined;
	const working = activity?.attention === "working";
	const unread = activity?.attention === "unread";

	const handleArchive = async () => {
		await onArchive();
		if (parentHold.kind === "ready" && parentHold.held.can.move !== undefined) {
			const mover = parentHold.held.can.move;
			await parentAction.overlap((ctx) =>
				mover.archiveWorkspace({ workspace: thread.threadSession, archived: true }, ctx),
			);
		}
	};

	return (
		<div className={styles.railThreadRow}>
			<button className={styles.railThread} onClick={onOpen} title={thread.title} type="button">
				{working ? <span className={`${styles.dot} ${styles.dotWorking}`} /> : null}
				{!working && unread ? <span className={`${styles.dot} ${styles.dotUnread}`} /> : null}
				<span className={styles.railThreadTitle}>{thread.title}</span>
			</button>
			<button
				aria-label={t("archive")}
				className={styles.railThreadArchive}
				onClick={(event) => {
					event.preventDefault();
					event.stopPropagation();
					void handleArchive();
				}}
				title={t("archive")}
				type="button"
			>
				<ArchiveIcon />
			</button>
		</div>
	);
}

function ThreadSeedRunner({ item }: { readonly item: PendingThreadSeed }) {
	const main = useMainConversation(item.session);
	const conversation = main.kind === "ready" ? main.main : undefined;
	const feed = useHeld(
		AgentConversation,
		conversation === undefined ? undefined : { session: item.session, conversation },
		NO_READ,
	);
	const sender = feed.kind === "ready" ? feed.held.can.send : undefined;
	const { overlap } = useAction(feed.kind === "ready" ? feed.held : undefined);
	const sentRef = useRef(false);

	useEffect(() => {
		if (sender === undefined || sentRef.current) return;
		sentRef.current = true;
		void overlap((ctx) =>
			sender.submit({ parts: [item.text], whenBusy: "steer", to: "agent", requestId: item.id }, ctx),
		).finally(() => {
			removeSeed(item.id);
		});
	}, [sender, overlap, item]);

	return null;
}

function copyText(text: string): Promise<void> {
	if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
		return navigator.clipboard.writeText(text);
	}
	return Promise.resolve();
}

function sessionUrlOf(session: SessionId): string {
	if (typeof document !== "undefined") {
		for (const a of document.querySelectorAll<HTMLAnchorElement>("nav a[href]")) {
			const href = a.getAttribute("href");
			if (href && href.includes(session)) {
				return new URL(href, window.location.origin).href;
			}
		}
	}
	if (typeof window !== "undefined") {
		return `${window.location.origin}/${session}`;
	}
	return session;
}

function CopyIdIcon() {
	return (
		<svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeWidth="1.7" viewBox="0 0 24 24" width="16">
			<rect height="13" rx="2" width="13" x="9" y="9" />
			<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
		</svg>
	);
}

const isSessionRow = (row: RailRow): boolean =>
	row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name;

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, StartThreadCommand);
	pageHold(self, ThreadSeedHold);
	self.contribute(CodingRailActions, [
		{
			id: threadsPlugin.id("copy-session-link"),
			title: messages.message("copySessionLink"),
			order: 72,
			icon: LinkIcon,
			appliesTo: isSessionRow,
			run: async (row) => {
				if (row.kind !== "workspace") return;
				await copyText(sessionUrlOf(row.workspace as SessionId));
			},
		},
		{
			id: threadsPlugin.id("copy-session-id"),
			title: messages.message("copySessionId"),
			order: 73,
			icon: CopyIdIcon,
			appliesTo: isSessionRow,
			run: async (row) => {
				if (row.kind !== "workspace") return;
				await copyText(row.workspace);
			},
		},
	]);
	self.contribute(SessionParts, [
		sidePart({
			token: ThreadPane,
			title: messages.message("paneTitle"),
			icon: CallSplitIcon,
			component: ThreadPaneView,
			route: threadRoute,
			opens: "open",
			tabs: "each",
			keepMounted: true,
		}),
	]);
	composerPart(self, {
		slot: "footer",
		part: threadsPlugin.id("launcher"),
		component: ThreadLauncher,
	});
	composerPart(self, {
		slot: "below",
		part: threadsPlugin.id("strip"),
		component: ThreadsDiscoveryStrip,
	});
});

// --- Parent composer insertion registry so a Thread pane can insert drafts into its parent session ---
type ParentInsertFn = (text: string) => void;
const parentInserts = new Map<SessionId, ParentInsertFn>();

function elementOf(node: Node | null): Element | null {
	if (node === null) return null;
	return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function readRecentTurns(container: Element): string {
	const nodes = Array.from(container.querySelectorAll("[data-transcript-user], [data-transcript-answer]"));
	const parts: string[] = [];
	for (const node of nodes.slice(-6)) {
		const role = node.hasAttribute("data-transcript-user") ? "User" : "Assistant";
		const txt = (node.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 1_200);
		if (txt) parts.push(`${role}: ${txt}`);
	}
	return parts.join("\n\n");
}

type AnchorRect = { readonly top: number; readonly bottom: number; readonly left: number; readonly width: number };

type LaunchMode =
	| { readonly kind: "idle" }
	| { readonly kind: "trigger"; readonly payload: SelectionPayload }
	| { readonly kind: "compose"; readonly quote: string; readonly answerText: string; readonly rect: AnchorRect };

function triggerPos(rect: AnchorRect): { readonly top: number; readonly left: number } {
	const vw = typeof window === "undefined" ? 1024 : window.innerWidth;
	// Offset slightly to the right of `add-to-chat`'s centered pill so both buttons sit side by side cleanly!
	const center = rect.left + rect.width / 2 + 122;
	const left = Math.max(12, Math.min(vw - 130, center));
	const above = rect.top - 40;
	const top = above >= 12 ? above : rect.bottom + 8;
	return { top, left };
}

function popoverPos(rect: AnchorRect): { readonly top: number; readonly left: number } {
	const vw = typeof window === "undefined" ? 1024 : window.innerWidth;
	const vh = typeof window === "undefined" ? 768 : window.innerHeight;
	const width = Math.min(400, vw - 24);
	const left = Math.max(12, Math.min(vw - width - 12, rect.left + rect.width / 2 - width / 2));
	const below = rect.bottom + 10;
	const top = below + 240 <= vh - 12 ? below : Math.max(12, rect.top - 248);
	return { top, left };
}

/** Mounted inside each session's composer footer: guards New Session screens (`where.session === undefined`). */
function ThreadLauncher(props: ComposerButtonProps) {
	if (!props.where.session) return null;
	return <ThreadLauncherInner {...props} parentSession={props.where.session} />;
}

function ThreadLauncherInner({
	where,
	insert,
	focus,
	parentSession,
}: ComposerButtonProps & { readonly parentSession: SessionId }) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const anchorRef = useRef<HTMLSpanElement>(null);
	const draggingRef = useRef(false);

	const sessionKey = `${where.workspace}:${parentSession}:${where.conversation ?? ""}`;

	useEffect(() => {
		return registerSelectionAction({
			id: "start-thread",
			sessionKey,
			label: t("startThread"),
			icon: CallSplitIcon,
			order: 20,
			onTrigger: (payload) => {
				setPrompt("");
				setError(null);
				setMode({ kind: "compose", quote: payload.quote, answerText: payload.answerText, rect: payload.rect });
			},
		});
	}, [sessionKey, t]);

	const located = useLocate({ kind: "workspace", workspace: parentSession });
	const parentPlace: WorkspaceId | undefined =
		located.kind === "ready"
			? (located.path[located.path.length - 2]?.workspace ?? PI_WORKSPACE)
			: undefined;

	const placeHold = useWorkspace(parentPlace, NO_READ);
	const maker = placeHold.kind === "ready" ? placeHold.held.can.make : undefined;
	const makeAction = useAction(placeHold.kind === "ready" ? placeHold.held : undefined);

	// Inherit the parent session's active model + thinking level instead of falling back to workspace defaults.
	const parentAgent = useSessionAgent(parentSession, AGENT_MODEL_READ);
	const parentModel =
		parentAgent.kind === "ready"
			? (parentAgent.held.data.settings.rows.find((row) => row.conversation === parentAgent.held.data.main)?.model ??
				parentAgent.held.data.model)
			: undefined;

	const storeHold = useHeld(ThreadsStore, EMPTY_PARAMS, NO_READ);
	const storeAction = useAction(storeHold.kind === "ready" ? storeHold.held : undefined);

	const [mode, setMode] = useState<LaunchMode>({ kind: "idle" });
	const [prompt, setPrompt] = useState("");
	const [launching, setLaunching] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const modeRef = useRef(mode);
	modeRef.current = mode;

	// Register parent composer insert handle + side opener so docked panes and sidebar nested threads work seamlessly.
	useEffect(() => {
		const fn: ParentInsertFn = (text) => {
			insert(text);
			focus();
		};
		parentInserts.set(parentSession, fn);
		const opener = (threadSession: SessionId) => {
			side?.open(ThreadPane, threadSession);
		};
		parentSideOpeners.set(parentSession, opener);
		if (pendingOpenThread !== null && pendingOpenThread.parentSession === parentSession) {
			const target = pendingOpenThread.threadSession;
			pendingOpenThread = null;
			side?.open(ThreadPane, target);
		}
		return () => {
			if (parentInserts.get(parentSession) === fn) parentInserts.delete(parentSession);
			if (parentSideOpeners.get(parentSession) === opener) parentSideOpeners.delete(parentSession);
		};
	}, [parentSession, insert, focus, side]);

	const syncSelection = useCallback(() => {
		if (!parentSession || modeRef.current.kind === "compose") return;
		const anchor = anchorRef.current;
		const container = anchor?.closest("[data-attach-drop]");
		if (!anchor || !container) return;
		const sel = anchor.ownerDocument.getSelection();
		if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
			setMode((now) => (now.kind === "trigger" ? { kind: "idle" } : now));
			return;
		}
		const text = sel.toString().trim();
		if (!text) return;
		const range = sel.getRangeAt(0);
		const startEl = elementOf(range.startContainer);
		const startAnswer = startEl?.closest("[data-transcript-answer]");
		const endAnswer = elementOf(range.endContainer)?.closest("[data-transcript-answer]");
		if (!startEl || !startAnswer || !endAnswer || !container.contains(startAnswer) || !container.contains(endAnswer)) {
			setMode((now) => (now.kind === "trigger" ? { kind: "idle" } : now));
			return;
		}
		const rect = range.getBoundingClientRect();
		const r: AnchorRect =
			rect.width === 0 && rect.height === 0
				? (() => {
						const f = range.getClientRects().item(0);
						return f
							? { top: f.top, bottom: f.bottom, left: f.left, width: f.width }
							: { top: 120, bottom: 140, left: 200, width: 120 };
					})()
				: { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width };
		setMode({
			kind: "trigger",
			payload: {
				quote: text.slice(0, 3_500),
				answerText: (startAnswer.textContent ?? "").trim().slice(0, 6_000),
				rect: r,
				range,
				startEl,
			},
		});
	}, [parentSession]);

	useEffect(() => {
		if (!parentSession) return;
		const anchor = anchorRef.current;
		if (!anchor) return;
		const doc = anchor.ownerDocument;
		const onDown = (event: PointerEvent) => {
			if ((event.target as Element | null)?.closest("[data-threads-ui]") !== null) return;
			draggingRef.current = true;
			if (modeRef.current.kind === "compose") {
				setMode({ kind: "idle" });
				setPrompt("");
				setError(null);
			}
		};
		const onUp = () => {
			if (!draggingRef.current) return;
			draggingRef.current = false;
			syncSelection();
		};
		const onSel = () => {
			if (!draggingRef.current && modeRef.current.kind !== "compose") syncSelection();
		};
		doc.addEventListener("pointerdown", onDown, true);
		doc.addEventListener("pointerup", onUp, true);
		doc.addEventListener("selectionchange", onSel);
		return () => {
			doc.removeEventListener("pointerdown", onDown, true);
			doc.removeEventListener("pointerup", onUp, true);
			doc.removeEventListener("selectionchange", onSel);
		};
	}, [parentSession, syncSelection]);

	// ⌘K -> Start thread from latest assistant response (no text selection needed!)
	useCommand(StartThreadCommand, () => {
		if (!parentSession) return;
		const container = anchorRef.current?.closest("[data-attach-drop]");
		const answers = container?.querySelectorAll("[data-transcript-answer]") ?? [];
		const last = answers.length > 0 ? answers[answers.length - 1]! : null;
		const answerText = (last?.textContent ?? "").trim().slice(0, 6_000);
		setPrompt("");
		setError(null);
		setMode({
			kind: "compose",
			quote: "",
			answerText,
			rect: { top: 140, bottom: 160, left: window.innerWidth / 2 - 100, width: 200 },
		});
	});

	const close = useCallback(() => {
		setMode({ kind: "idle" });
		setPrompt("");
		setError(null);
	}, []);

	const launch = useCallback(async () => {
		if (mode.kind !== "compose" || !parentSession || launching) return;
		const trimmedPrompt = prompt.trim();
		if (!trimmedPrompt) return;
		if (!maker) {
			setError("Cannot create a thread session in this workspace.");
			return;
		}
		if (storeHold.kind !== "ready") {
			setError("Threads store is still loading.");
			return;
		}

		setLaunching(true);
		setError(null);
		try {
			const title = formatThreadTitle(trimmedPrompt, mode.quote);
			const created = await makeAction.overlap((ctx) =>
				maker.makeWorkspace(
					{
						kind: SessionWorkspace.name,
						name: `Thread: ${title}`,
						input: {
							...(parentModel !== undefined ? { model: parentModel } : {}),
							nameFromFirstMessage: false,
						},
					},
					ctx,
				),
			);
			if (created.kind === "failed") {
				setError(created.error);
				return;
			}
			const threadSession = sessionOf(created.value.workspace);

			const container = anchorRef.current?.closest("[data-attach-drop]");
			const recentTurns = container ? readRecentTurns(container) : "";
			const contextMode: ThreadContextMode = "recent";
			const seedText = buildThreadSeedMessage({
				prompt: trimmedPrompt,
				quote: mode.quote,
				answerText: mode.answerText,
				recentTurns,
				contextMode,
			});

			await storeAction.overlap((ctx) =>
				storeHold.held.plain.add(
					{
						parentSession,
						threadSession,
						title,
						quote: mode.quote,
						contextMode,
					},
					ctx,
				),
			);
			notifyThreadsChanged();
			enqueueSeed({ id: crypto.randomUUID(), session: threadSession, text: seedText });

			anchorRef.current?.ownerDocument.getSelection()?.removeAllRanges();
			close();
			side?.open(ThreadPane, threadSession);
		} finally {
			setLaunching(false);
		}
	}, [mode, parentSession, launching, prompt, maker, storeHold, makeAction, storeAction, parentModel, close, side]);

	if (!parentSession) return null;
	const portalTarget = anchorRef.current?.ownerDocument.body ?? (typeof document === "undefined" ? null : document.body);

	return (
		<>
			<span className={styles.anchor} ref={anchorRef} />
			{mode.kind === "trigger" ? (
				<UnifiedSelectionToolbar
					ownerId="start-thread"
					payload={mode.payload}
					portalTarget={portalTarget}
					sessionKey={sessionKey}
				/>
			) : null}
			{portalTarget !== null && mode.kind === "compose"
				? createPortal(
						<div
							aria-label={t("startThread")}
							className={styles.popover}
							data-threads-composer=""
							data-threads-ui=""
							role="dialog"
							style={popoverPos(mode.rect)}
						>
							<div className={styles.popoverHeader}>
								<span>{t("startThread")}</span>
							</div>
							{mode.quote ? <blockquote className={styles.quote}>{mode.quote}</blockquote> : null}
							<MiniWordgardEditor
								ariaLabel={t("promptPlaceholder")}
								autoFocus
								onCancel={close}
								onChange={setPrompt}
								onSubmit={() => void launch()}
								placeholder={t("promptPlaceholder")}
							/>
							<div className={styles.controlsRow}>
								<div className={styles.actions}>
									<Button density="compact" hierarchy="tertiary" onClick={close}>
										{t("cancel")}
									</Button>
									<Button
										density="compact"
										disabled={launching || prompt.trim() === ""}
										onClick={() => void launch()}
									>
										{launching ? t("launching") : t("launch")}
									</Button>
								</div>
							</div>
							{error ? <p className={styles.error}>{error}</p> : null}
						</div>,
						portalTarget,
					)
				: null}
		</>
	);
}

/** Discovery strip under the parent session's composer listing active linked threads with live status. */
function ThreadsDiscoveryStrip({ where }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const parentSession = where.session;
	const storeHold = useHeld(ThreadsStore, EMPTY_PARAMS, NO_READ);
	const storeAction = useAction(storeHold.kind === "ready" ? storeHold.held : undefined);
	const [threads, setThreads] = useState<readonly ThreadRecord[]>([]);

	const latest = useRef({ storeHold, storeAction, parentSession });
	latest.current = { storeHold, storeAction, parentSession };

	const refresh = useCallback(async () => {
		const { storeHold: sh, storeAction: sa, parentSession: ps } = latest.current;
		if (!ps || sh.kind !== "ready") return;
		const res = await sa.overlap((ctx) => sh.held.plain.list({ parentSession: ps }, ctx));
		if (res.kind === "done") setThreads(res.value.threads);
	}, []);

	useEffect(() => {
		if (!parentSession || storeHold.kind !== "ready") return;
		void refresh();
		const onChange = () => void refresh();
		threadChangeListeners.add(onChange);
		return () => {
			threadChangeListeners.delete(onChange);
		};
	}, [parentSession, storeHold.kind, refresh]);

	if (!parentSession || threads.length === 0) return null;

	return (
		<div className={styles.strip} data-threads-strip="">
			<span className={styles.stripLabel}>{t("threadsHeading")}</span>
			{threads.map((thread) => (
				<ThreadStripItem
					key={thread.id}
					onOpen={() => side?.open(ThreadPane, thread.threadSession)}
					thread={thread}
				/>
			))}
		</div>
	);
}

function ThreadStripItem({ thread, onOpen }: { readonly thread: ThreadRecord; readonly onOpen: () => void }) {
	const ws = useWorkspace(thread.threadSession, ACTIVITY_READ);
	const activity = ws.kind === "ready" ? (ws.held.data.activity as { attention?: string } | undefined) : undefined;
	const working = activity?.attention === "working";
	const unread = activity?.attention === "unread";
	return (
		<button className={styles.threadBtn} onClick={onOpen} title={thread.title} type="button">
			{working ? <span className={`${styles.dot} ${styles.dotWorking}`} /> : null}
			{!working && unread ? <span className={`${styles.dot} ${styles.dotUnread}`} /> : null}
			<span className={styles.threadBtnTitle}>{thread.title}</span>
		</button>
	);
}

/** Dockable side pane rendering an independent thread session (`Transcript` + `SessionComposer`) + parent draft export. */
function ThreadPaneView({ session: parentSession, route }: SidePartProps<SessionId>) {
	const { t } = useMessages(messages);
	const threadSession = route.value;
	const paneRef = useRef<HTMLDivElement>(null);
	const composer = useRef<SessionComposerHandle>(null);

	const main = useMainConversation(threadSession);
	const conversation = main.kind === "ready" ? main.main : undefined;
	const feed = useHeld(
		AgentConversation,
		conversation === undefined ? undefined : { session: threadSession, conversation },
		NO_READ,
	);
	const writes = feed.kind === "ready" && feed.held.can.send !== undefined;
	const { onShown } = useMarkRead(threadSession);

	const storeHold = useHeld(ThreadsStore, EMPTY_PARAMS, NO_READ);
	const storeAction = useAction(storeHold.kind === "ready" ? storeHold.held : undefined);
	const [record, setRecord] = useState<ThreadRecord | undefined>(undefined);
	const [copied, setCopied] = useState(false);
	const [archived, setArchived] = useState(false);

	useEffect(() => {
		if (storeHold.kind !== "ready") return;
		void storeAction
			.overlap((ctx) => storeHold.held.plain.getByThread({ threadSession }, ctx))
			.then((res) => {
				if (res.kind === "done") setRecord(res.value.thread);
			});
	}, [storeHold, storeAction, threadSession]);

	const quote = useCallback((q: Quote) => composer.current?.quote(q), []);
	const pickModel = useCallback(() => composer.current?.pickModel(), []);

	const sendToParentDraft = () => {
		const root = paneRef.current;
		const sel = root?.ownerDocument.getSelection()?.toString().trim();
		let payload = sel || "";
		if (!payload && root) {
			const answers = root.querySelectorAll("[data-transcript-answer]");
			const last = answers.length > 0 ? answers[answers.length - 1]! : null;
			payload = (last?.textContent ?? "").trim();
		}
		if (!payload) return;

		const formatted = `From thread "${record?.title ?? "Thread"}":\n\n${payload}`;
		const targetParent = record?.parentSession ?? parentSession;
		const rich = getRichComposer({ workspace: targetParent, session: targetParent });
		const directInsert = parentInserts.get(targetParent);
		if (directInsert) {
			directInsert(formatted);
		} else if (rich) {
			rich.focus();
		}
		setCopied(true);
		window.setTimeout(() => setCopied(false), 1_600);
	};

	const archiveThread = async () => {
		if (record && storeHold.kind === "ready") {
			await storeAction.overlap((ctx) => storeHold.held.plain.archive({ id: record.id, archived: !archived }, ctx));
			setArchived(!archived);
			notifyThreadsChanged();
		}
	};

	return (
		<div className={styles.pane} data-thread-pane={threadSession} ref={paneRef}>
			<div className={styles.paneHeader}>
				<div className={styles.paneMeta}>
					<span className={styles.paneTitle}>{record?.title ?? t("paneTitle")}</span>
					{record?.quote ? <span className={styles.paneQuote}>“{record.quote}”</span> : null}
				</div>
				<div className={styles.paneActions}>
					<Button density="compact" hierarchy="secondary" onClick={sendToParentDraft}>
						{copied ? t("sentToParent") : t("sendToParent")}
					</Button>
					<Button density="compact" hierarchy="tertiary" onClick={() => void archiveThread()}>
						{archived ? "Restore" : t("archive")}
					</Button>
				</div>
			</div>
			<AttachDrop to={composer}>
				<div className={styles.paneBody}>
					<Transcript
						conversation={conversation}
						onPickModel={writes ? pickModel : undefined}
						onQuote={writes ? quote : undefined}
						onShown={onShown}
						session={threadSession}
					/>
					<TranscriptDock>
						{writes && conversation !== undefined ? (
							<SessionComposer conversation={conversation} key={conversation} ref={composer} session={threadSession} />
						) : null}
					</TranscriptDock>
				</div>
			</AttachDrop>
		</div>
	);
}
