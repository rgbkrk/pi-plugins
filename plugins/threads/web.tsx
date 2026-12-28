// The Threads plugin's web facet:
// 1. Floating "Start thread" action on assistant text selection + `⌘K` command to launch from latest response.
// 2. Creates an independent `SessionWorkspace` in the parent session's Project, links it in `ThreadsStore`,
//    delivers the seeded initial prompt via a page-lifetime `ThreadSeedHold`, and opens it in a dockable side pane.
// 3. Dockable `ThreadPane` (`tabs: "each"`) rendering `<Transcript>` + `<SessionComposer>` + "Send to parent draft".
// 4. Parent session discovery strip showing active threads with live `working` / `unread` indicators.

import { Button, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, type SessionId, sessionOf, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CallSplitIcon,
	type Command,
	command,
	createPortal,
	pageHold,
	type RouteShape,
	useAction,
	useCommand,
	useHeld,
	useLocate,
	useMessages,
	useWorkspace,
	plugin as webPlugin,
} from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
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
	type KeyboardEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { getRichComposer } from "../composer/bridge.ts";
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

/** Simple event bus so the parent Threads strip refreshes immediately when a thread is added or archived. */
const threadChangeListeners = new Set<() => void>();
function notifyThreadsChanged(): void {
	for (const fn of threadChangeListeners) fn();
}

function ThreadSeedHold() {
	const items = useSyncExternalStore(subscribeSeeds, getSeeds);
	return (
		<>
			{items.map((item) => (
				<ThreadSeedRunner item={item} key={item.id} />
			))}
		</>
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

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, StartThreadCommand);
	pageHold(self, ThreadSeedHold);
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

/** Mounted inside each session's composer footer: handles selection -> Start thread, `⌘K`, and parent draft inserts. */
function ThreadLauncher({ where, insert, focus }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const anchorRef = useRef<HTMLSpanElement>(null);
	const draggingRef = useRef(false);

	const parentSession = where.session;
	const sessionKey = `${where.workspace}:${where.session ?? ""}:${where.conversation ?? ""}`;

	useEffect(() => {
		if (!parentSession) return;
		return registerSelectionAction({
			id: "start-thread",
			sessionKey,
			label: t("startThread"),
			icon: CallSplitIcon,
			order: 20,
			onTrigger: (payload) => {
				setPrompt("");
				setError(null);
				setContextMode("excerpt");
				setMode({ kind: "compose", quote: payload.quote, answerText: payload.answerText, rect: payload.rect });
			},
		});
	}, [parentSession, sessionKey, t]);

	const located = useLocate(parentSession ? { kind: "workspace", workspace: parentSession } : undefined);
	const parentPlace: WorkspaceId | undefined =
		located.kind === "ready"
			? (located.path[located.path.length - 2]?.workspace ?? PI_WORKSPACE)
			: undefined;

	const placeHold = useWorkspace(parentPlace, NO_READ);
	const maker = placeHold.kind === "ready" ? placeHold.held.can.make : undefined;
	const makeAction = useAction(placeHold.kind === "ready" ? placeHold.held : undefined);

	const storeHold = useHeld(ThreadsStore, EMPTY_PARAMS, NO_READ);
	const storeAction = useAction(storeHold.kind === "ready" ? storeHold.held : undefined);

	const [mode, setMode] = useState<LaunchMode>({ kind: "idle" });
	const [prompt, setPrompt] = useState("");
	const [contextMode, setContextMode] = useState<ThreadContextMode>("excerpt");
	const [launching, setLaunching] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const modeRef = useRef(mode);
	modeRef.current = mode;

	// Register parent composer insert handle so docked Thread panes can send findings back as a draft.
	useEffect(() => {
		if (!parentSession) return;
		const fn: ParentInsertFn = (text) => {
			insert(text);
			focus();
		};
		parentInserts.set(parentSession, fn);
		return () => {
			if (parentInserts.get(parentSession) === fn) parentInserts.delete(parentSession);
		};
	}, [parentSession, insert, focus]);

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
		setContextMode(answerText ? "message" : "recent");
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
						input: { nameFromFirstMessage: false },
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
	}, [mode, parentSession, launching, prompt, maker, storeHold, makeAction, storeAction, contextMode, close, side]);

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Escape") {
			event.preventDefault();
			close();
			return;
		}
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			void launch();
		}
	};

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
							<TextArea
								aria-label={t("promptPlaceholder")}
								autoFocus
								maxLength={4_000}
								onKeyDown={onKeyDown}
								onValueChange={(v: string) => setPrompt(v)}
								placeholder={t("promptPlaceholder")}
								value={prompt}
							/>
							<div className={styles.controlsRow}>
								<select
									aria-label={t("contextLabel")}
									className={styles.contextSelect}
									onChange={(event) => setContextMode(event.target.value as ThreadContextMode)}
									value={contextMode}
								>
									{mode.quote ? <option value="excerpt">{t("ctxExcerpt")}</option> : null}
									{mode.answerText ? <option value="message">{t("ctxMessage")}</option> : null}
									<option value="recent">{t("ctxRecent")}</option>
									<option value="none">{t("ctxNone")}</option>
								</select>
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
