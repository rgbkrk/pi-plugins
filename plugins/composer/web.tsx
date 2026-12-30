// The Rich Composer plugin's web facet: replaces Pi Roam's `Composer` component token with a Wordgard rich-text
// editor supporting Markdown blocks, inline mention/annotation/file chips, editable dictated spans, and atomic
// range splices with exact-span polish shimmer decorations.

import { Composer as ElanorComposer, IconButton, Notice, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, type JsonValue, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { MentionTypeName, MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, type SendPart, type SendTo, type WhenBusy } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	ArrowUpwardIcon,
	AutoAwesomeIcon,
	Components,
	componentOf,
	createPortal,
	pageHold,
	StopCircleIcon,
	useAction,
	useHeld,
	useMessages,
	useRegistry,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import {
	PreferenceChoice,
	type PreferenceControlProps,
	preferenceView,
	usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import { useMainConversation, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type Attach,
	type AttachReport,
	Composer,
	type ComposerButtonProps,
	type ComposerPart,
	ComposerParts,
	type ComposerProps,
	type ComposerSegment,
	type HandOver,
	type Quote,
	type SendHow,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type ChangeEvent,
	type MouseEvent,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Leaf, Mark, type Node as WGNode, type Plot, type Token } from "wordgard/doc";
import { KeyBinding, placeholder as wgPlaceholder, Wordgard } from "wordgard/editor";
import { history } from "wordgard/history";
import { GardSelection, GardState } from "wordgard/state";
import { CodeBlock, CodeBlockLanguage, LineBreak, Paragraph } from "wordgard/types";
import { type RichComposerEvent, type RichComposerHandle, registerRichComposer } from "./bridge.ts";
import styles from "./composer.module.css";
import {
	ComposerRefineModel,
	ComposerRefiner,
	ComposerShell,
	REFINE_PRESETS,
	SHELL_OUTPUT_BYTES,
	SHELL_TIMEOUT_MS,
} from "./contract.ts";
import { messages } from "./messages.ts";
import {
	composerSchemaExtensions,
	DictatedMark,
	diffChangedRanges,
	docToSendParts,
	ghostTextField,
	hasLineBreakBetween,
	isDocEmpty,
	MentionLeaf,
	type MentionLeafValue,
	setFlashRanges,
	setGhostTextEffect,
	setPendingRefineRange,
	type TextRange,
	textBetween,
	trackedSpansField,
	trackSpanEffect,
} from "./schema.ts";
import {
	type SuggestionKeyHandler,
	useSuggestionEntries,
	WordgardSuggestions,
} from "./suggestions.tsx";
import { bangLineAt, bangOnlyDoc } from "./bang.ts";
import { type ActiveTriggerMatch, findActiveTrigger } from "./trigger-match.ts";
import { getStartWorktreeHook } from "../worktrees/web.tsx";

const ALL_SLOTS: readonly ComposerPart["slot"][] = ["controls", "footer", "below", "suggestions", "attach"];
const NO_READ = [] as const;
const EMPTY_REFINER_PARAMS = {} as const;
const DRAFT_PREFIX = "rgbkrk.composer.draft.v1:";

/** Pending first-message sends handed over from a New Session (`StartComposer`) screen. */
type PendingHandedSend = {
	readonly id: string;
	readonly session: SessionId;
	readonly parts: readonly SendPart[];
	readonly how: SendHow;
	readonly worktreeLocation?: { readonly machine: string; readonly folder: string } | undefined;
};

let handedQueue: readonly PendingHandedSend[] = [];
const handedListeners = new Set<() => void>();

function notifyHanded(): void {
	for (const fn of handedListeners) fn();
}

function enqueueHandedSend(entry: PendingHandedSend): void {
	handedQueue = [...handedQueue, entry];
	notifyHanded();
}

function removeHandedSend(id: string): void {
	handedQueue = handedQueue.filter((e) => e.id !== id);
	notifyHanded();
}

function subscribeHanded(listener: () => void): () => void {
	handedListeners.add(listener);
	return () => handedListeners.delete(listener);
}

function getHandedQueue(): readonly PendingHandedSend[] {
	return handedQueue;
}

/** Page-lifetime hold that delivers messages handed over from New Session screens once the new session is ready. */
function HandedSendHold() {
	const items = useSyncExternalStore(subscribeHanded, getHandedQueue);
	return (
		<>
			{items.map((item) => (
				<HandedSendRunner item={item} key={item.id} />
			))}
		</>
	);
}

function HandedSendRunner({ item }: { readonly item: PendingHandedSend }) {
	const main = useMainConversation(item.session);
	const conversation = main.kind === "ready" ? main.main : undefined;
	const feed = useHeld(
		AgentConversation,
		conversation === undefined ? undefined : { session: item.session, conversation },
		NO_READ,
	);
	const sender = feed.kind === "ready" ? feed.held.can.send : undefined;
	const { overlap } = useAction(feed.kind === "ready" ? feed.held : undefined);

	const wsHold = useWorkspace(item.session, NO_READ);
	const wsAction = useAction(wsHold.kind === "ready" ? wsHold.held : undefined);
	const agentHold = useSessionAgent(item.session, NO_READ);
	const agentAction = useAction(agentHold.kind === "ready" ? agentHold.held : undefined);
	const refinerHold = useHeld(ComposerRefiner, EMPTY_REFINER_PARAMS, NO_READ);
	const refinerAction = useAction(refinerHold.kind === "ready" ? refinerHold.held : undefined);

	const sentRef = useRef(false);
	const namedRef = useRef(false);
	const [sentDone, setSentDone] = useState(false);

	// 1. If a fresh worktree was provisioned, move the session's location to it FIRST (preserving the exact model
	//    and thinking level chosen on the New Session screen!), then deliver the first message.
	useEffect(() => {
		if (sender === undefined || sentRef.current) return;
		if (item.worktreeLocation !== undefined && agentHold.kind === "loading") return;
		sentRef.current = true;
		void (async () => {
			try {
				if (
					item.worktreeLocation !== undefined &&
					agentHold.kind === "ready" &&
					agentHold.held.can.configure !== undefined
				) {
					const cfg = agentHold.held.can.configure;
					const targetLoc = item.worktreeLocation;
					await agentAction.overlap((ctx) =>
						cfg.moveLocation(
							{
								location: {
									machine: targetLoc.machine as never,
									folder: targetLoc.folder,
								},
							},
							ctx,
						),
					);
				}
				await overlap((ctx) =>
					sender.submit(
						{ parts: [...item.parts], whenBusy: item.how.whenBusy, to: item.how.to, requestId: item.id },
						ctx,
					),
				);
			} finally {
				setSentDone(true);
			}
		})();
	}, [sender, overlap, agentHold, agentAction, item]);

	// 2. After the first message lands (so server-side `nameFromFirstMessage` can't overwrite us) and both
	//    `ComposerRefiner` and `Workspace` holds are ready, generate a concise topical title and rename the session.
	useEffect(() => {
		if (!sentDone || namedRef.current) return;
		const plainPrompt = item.parts
			.map((p) => (typeof p === "string" ? p : `@${p.label}`))
			.join("")
			.trim();
		if (plainPrompt.length < 4) {
			namedRef.current = true;
			removeHandedSend(item.id);
			return;
		}
		if (refinerHold.kind === "loading" || wsHold.kind === "loading") return;
		namedRef.current = true;
		if (refinerHold.kind !== "ready" || wsHold.kind !== "ready" || wsHold.held.can.rename === undefined) {
			removeHandedSend(item.id);
			return;
		}
		const refinerHeld = refinerHold.held;
		const renamer = wsHold.held.can.rename;
		void (async () => {
			try {
				const res = await refinerAction.overlap((ctx) =>
					refinerHeld.plain.nameSession({ prompt: plainPrompt.slice(0, 4_000) }, ctx),
				);
				if (res.kind === "done" && res.value.title) {
					const title = res.value.title;
					await wsAction.overlap((ctx) => renamer.setName({ name: title }, ctx));
				}
			} finally {
				removeHandedSend(item.id);
			}
		})();
	}, [sentDone, refinerHold, wsHold, refinerAction, wsAction, item]);

	return null;
}

function saveDraft(draftKey: string, doc: Plot.Doc): void {
	try {
		const storageKey = `${DRAFT_PREFIX}${draftKey}`;
		if (isDocEmpty(doc)) {
			window.localStorage.removeItem(storageKey);
		} else {
			window.localStorage.setItem(storageKey, JSON.stringify(doc.toJSON()));
		}
	} catch {
		// Ignore quota or storage errors.
	}
}

function clearSavedDraft(draftKey: string): void {
	try {
		window.localStorage.removeItem(`${DRAFT_PREFIX}${draftKey}`);
	} catch {
		// Ignore storage errors.
	}
}

function loadSavedDraft(draftKey: string, state: GardState): Plot.Doc | undefined {
	try {
		const raw = window.localStorage.getItem(`${DRAFT_PREFIX}${draftKey}`);
		if (!raw) return undefined;
		const parsed = JSON.parse(raw) as WGNode.JSON;
		const node = state.schema.nodeFromJSON(parsed);
		if (node.isPlot) return node as Plot.Doc;
	} catch {
		// Ignore corrupted or incompatible drafts.
	}
	return undefined;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(Components, [componentOf(Composer, WordgardComposer, { replaces: true })]);
	preferenceView(self, {
		preference: ComposerRefineModel,
		title: messages.message("prefRefineTitle"),
		group: messages.message("prefGroup"),
		description: messages.message("prefRefineHint"),
		component: RefineModelPicker,
	});
	pageHold(self, HandedSendHold);
});

const EMPTY_PARAMS = {} as const;

/** Settings control for picking the fast model behind ⌘⇧R prompt tightening. */
function RefineModelPicker(named: PreferenceControlProps) {
	const [model, set] = usePreference(ComposerRefineModel);
	return (
		<PreferenceChoice
			data={{ "data-preference-choice": ComposerRefineModel.name }}
			onPick={set}
			options={REFINE_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
			value={model}
			{...named}
		/>
	);
}

/** Reads the last 2 visible messages in this conversation to give the prompt refiner accurate context. */
function readRecentConversationContext(anchor: Element | null): string | undefined {
	const root = anchor?.closest("[data-attach-drop]");
	if (!root) return undefined;
	const nodes = Array.from(root.querySelectorAll("[data-transcript-answer], [data-transcript-user]"));
	if (nodes.length === 0) return undefined;
	const parts: string[] = [];
	for (const node of nodes.slice(-2)) {
		const role = node.hasAttribute("data-transcript-answer") ? "Assistant" : "User";
		const text = (node.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 700);
		if (text !== "") parts.push(`${role}: ${text}`);
	}
	const combined = parts.join("\n").slice(0, 1_600);
	return combined || undefined;
}

/** Keeps focus in Wordgard when clicking composer toolbar buttons. */
function keepFocus(event: MouseEvent<HTMLElement>): void {
	const target = event.target as Element;
	if (target.closest("input, textarea, select, [contenteditable]") !== null) return;
	event.preventDefault();
}

/** Converts a `Quote` into clean Markdown blockquote text. */
function quoteMarkdown(quote: Quote): string {
	const quoted = quote.markdown
		.trim()
		.split("\n")
		.map((line) => (line === "" ? ">" : `> ${line}`))
		.join("\n");
	return `${quoted}\n\n`;
}

/** Renders all registered `attach` parts from `ComposerParts` and reports the first active `Attach` handler. */
function AttachBridge({
	where,
	onAttachReady,
}: {
	readonly where: MentionWhere;
	readonly onAttachReady: (attach: Attach | undefined) => void;
}) {
	const parts = useRegistry(ComposerParts);
	const attachers = useMemo(() => {
		const out: Extract<ComposerPart, { readonly slot: "attach" }>[] = [];
		for (const { value } of parts?.values() ?? []) {
			if (value.slot === "attach") out.push(value);
		}
		return out;
	}, [parts]);

	const reportsRef = useRef(new Map<string, AttachReport>());
	const onReadyRef = useRef(onAttachReady);
	onReadyRef.current = onAttachReady;

	const recompute = useCallback(() => {
		for (const entry of attachers) {
			const r = reportsRef.current.get(entry.part);
			if (r?.kind === "attach") {
				onReadyRef.current(r.attach);
				return;
			}
		}
		onReadyRef.current(undefined);
	}, [attachers]);

	useEffect(() => {
		recompute();
	}, [recompute]);

	return (
		<>
			{attachers.map((entry) => (
				<AttacherMount
					Component={entry.component}
					key={entry.part}
					onReport={(rep) => {
						if (rep === undefined) reportsRef.current.delete(entry.part);
						else reportsRef.current.set(entry.part, rep);
						recompute();
					}}
					where={where}
				/>
			))}
		</>
	);
}

function AttacherMount({
	Component,
	where,
	onReport,
}: {
	readonly Component: Extract<ComposerPart, { readonly slot: "attach" }>["component"];
	readonly where: MentionWhere;
	readonly onReport: (report: AttachReport | undefined) => void;
}) {
	const onReportRef = useRef(onReport);
	onReportRef.current = onReport;
	const report = useCallback((rep: AttachReport) => onReportRef.current(rep), []);
	useEffect(() => () => onReportRef.current(undefined), []);
	return <Component report={report} where={where} />;
}

/** Wordgard-backed replacement for Pi Roam's `Composer` token. */
export function WordgardComposer(props: ComposerProps) {
	const { t } = useMessages(messages);
	const { overlap } = useAction();
	const partsRegistry = useRegistry(ComposerParts);
	const suggestionEntries = useSuggestionEntries();
	const refiner = useHeld(ComposerRefiner, EMPTY_PARAMS, NO_READ);
	const refinerAction = useAction(refiner.kind === "ready" ? refiner.held : undefined);
	const shell = useHeld(ComposerShell, EMPTY_PARAMS, NO_READ);
	const [refineModel] = usePreference(ComposerRefineModel);

	const panelRef = useRef<HTMLDivElement>(null);
	const mountRef = useRef<HTMLDivElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const editorRef = useRef<Wordgard | null>(null);
	const flashTimerRef = useRef<number | null>(null);
	const previewUrlsRef = useRef(new Map<string, string>());
	const suggestionKeysRef = useRef<SuggestionKeyHandler | null>(null);
	const dismissedTriggerAtRef = useRef<number | null>(null);
	const eventListenersRef = useRef(new Set<(event: RichComposerEvent) => void>());

	const emitEvent = useCallback((event: RichComposerEvent) => {
		for (const listener of eventListenersRef.current) {
			try {
				listener(event);
			} catch {
				// Never let a listener break composer updates.
			}
		}
	}, []);

	const [empty, setEmpty] = useState(true);
	const [hasSelection, setHasSelection] = useState(false);
	const [refining, setRefining] = useState(false);
	const [activeTrigger, setActiveTrigger] = useState<ActiveTriggerMatch | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [uploading, setUploading] = useState(0);
	const [attachFn, setAttachFn] = useState<Attach | undefined>(undefined);
	const [hoveredChip, setHoveredChip] = useState<{
		readonly chip: MentionLeafValue;
		readonly imageUrl?: string | undefined;
		readonly top: number;
		readonly left: number;
	} | null>(null);

	const triggers = useMemo(() => suggestionEntries.map((entry) => entry.trigger), [suggestionEntries]);

	useEffect(() => {
		const urls = previewUrlsRef.current;
		return () => {
			for (const url of urls.values()) URL.revokeObjectURL(url);
			urls.clear();
		};
	}, []);

	const bangRunningRef = useRef(false);
	const bangStampRef = useRef(0);
	const runBangRef = useRef<(bang: { readonly command: string; readonly after: number }) => void>(() => {});
	const latestRef = useRef({ props, overlap, attachFn, triggers, refiner, refinerAction, refineModel, shell });
	useLayoutEffect(() => {
		latestRef.current = { props, overlap, attachFn, triggers, refiner, refinerAction, refineModel, shell };
	});

	const clearDoc = useCallback((wg: Wordgard) => {
		const emptyDoc = wg.state.schema.doc([Paragraph.create([])]);
		wg.dispatch({
			changes: { from: 0, to: wg.state.doc.length, insert: emptyDoc.content },
			selection: GardSelection.Text.create({ anchor: 1 }),
			effects: [setFlashRanges.of([]), trackSpanEffect.of({ kind: "clearAll" })],
		});
		// Revoke per-message preview object URLs on send/clear so long sessions don't leak blobs.
		for (const url of previewUrlsRef.current.values()) URL.revokeObjectURL(url);
		previewUrlsRef.current.clear();
		clearSavedDraft(latestRef.current.props.draft);
		setEmpty(true);
	}, []);

	const submit = useCallback(
		(whenBusy: WhenBusy = "steer", to?: SendTo) => {
			const wg = editorRef.current;
			if (wg === null) return;
			if (bangRunningRef.current) {
				setError(t("bangRunning"));
				return;
			}
			if (isDocEmpty(wg.state.doc)) return;
			const bare = bangOnlyDoc(wg.state.doc);
			if (bare !== null) {
				runBangRef.current(bare);
				return;
			}
			const sendParts: readonly SendPart[] = docToSendParts(wg.state.doc);
			if (sendParts.length === 0) return;

			const { props: curProps, overlap: curOverlap } = latestRef.current;
			const how: SendHow = { whenBusy, to: to ?? (curProps.chat?.on ? "people" : "agent") };
			const prevDoc = wg.state.doc;
			const sentPlainText = sendParts.map((p) => (typeof p === "string" ? p : `@${p.label}`)).join("").trim();
			if (sentPlainText !== "") emitEvent({ kind: "send", text: sentPlainText });

			clearDoc(wg);
			curProps.notice?.onClose();
			setError(null);

			// Outside a session (StartComposer / New Session screen): if `rgbkrk.worktrees` has "New worktree" toggled
			// ON, provision the APFS-cloned worktree first, then let `StartComposer` create the session natively so the
			// user's chosen model, thinking level, and privacy settings are 100% preserved, and move its folder before
			// delivering the first message.
			if (curProps.where.session === undefined) {
				const startWorktree = getStartWorktreeHook(curProps.where.workspace);
				const dispatchStart = (worktreeLocation?: { readonly machine: string; readonly folder: string }) => {
					let handed = false;
					const handOver: HandOver = (session) => {
						if (handed) return;
						handed = true;
						enqueueHandedSend({
							id: crypto.randomUUID(),
							session,
							parts: sendParts,
							how,
							...(worktreeLocation ? { worktreeLocation } : {}),
						});
					};
					void curOverlap((ctx) => curProps.send(sendParts, how, ctx, handOver)).then((result) => {
						if (handed) return;
						if (result.kind === "failed") {
							setError(result.error);
							const curWg = editorRef.current;
							if (curWg !== null && isDocEmpty(curWg.state.doc)) {
								curWg.dispatch({
									changes: { from: 0, to: curWg.state.doc.length, insert: prevDoc.content },
								});
								saveDraft(curProps.draft, prevDoc);
								setEmpty(false);
							}
						}
					});
				};

				if (startWorktree !== undefined) {
					void startWorktree({ workspace: curProps.where.workspace }).then((wtLoc) => {
						if (wtLoc !== null) {
							dispatchStart(wtLoc);
						} else {
							const curWg = editorRef.current;
							if (curWg !== null && isDocEmpty(curWg.state.doc)) {
								curWg.dispatch({
									changes: { from: 0, to: curWg.state.doc.length, insert: prevDoc.content },
								});
								saveDraft(curProps.draft, prevDoc);
								setEmpty(false);
							}
						}
					});
					return;
				}

				dispatchStart();
				return;
			}

			void curOverlap((ctx) => curProps.send(sendParts, how, ctx)).then((result) => {
				if (result.kind === "failed") {
					setError(result.error);
					// Restore the unsent doc if the composer is still empty.
					const curWg = editorRef.current;
					if (curWg !== null && isDocEmpty(curWg.state.doc)) {
						curWg.dispatch({
							changes: { from: 0, to: curWg.state.doc.length, insert: prevDoc.content },
						});
						saveDraft(curProps.draft, prevDoc);
						setEmpty(false);
					}
				}
			});
		},
		[clearDoc],
	);

	const stop = useCallback(() => {
		const { props: curProps, overlap: curOverlap } = latestRef.current;
		if (curProps.stop === undefined) return;
		void curOverlap(curProps.stop).then((result) => {
			if (result.kind === "failed") setError(result.error);
		});
	}, []);

	/** Inserts plain text or MentionChip segments at the current selection (with spacing where appropriate). */
	const insertValue = useCallback((value: string | readonly ComposerSegment[]) => {
		const wg = editorRef.current;
		if (wg === null) return;
		const sel = wg.state.selection;
		const from = sel.from;
		const to = sel.to;

		const nodes: WGNode[] = [];
		const segments = typeof value === "string" ? [value] : value;

		// Add a leading space if inserting directly after non-whitespace text.
		const beforeText = from > 1 ? textBetween(wg.state.doc, Math.max(0, from - 1), from) : "";
		if (beforeText !== "" && !/\s/.test(beforeText)) {
			nodes.push(Leaf.text(" "));
		}

		for (let i = 0; i < segments.length; i += 1) {
			const seg = segments[i]!;
			if (typeof seg === "string") {
				if (seg !== "") nodes.push(Leaf.text(seg));
			} else if (seg.kind === "mention") {
				const leafVal: MentionLeafValue = {
					id: seg.id,
					type: seg.type,
					subject: seg.subject,
					label: seg.label,
				};
				nodes.push(MentionLeaf.of(leafVal));
				nodes.push(Leaf.text(" "));
			}
		}
		if (nodes.length === 0) return;

		// If the caret is on a gap cursor (depth === 0, e.g. right below a trailing CodeBlock), wrap inline nodes in a
		// new Paragraph so mention/annotation chips and pasted text always land cleanly!
		const resolved = wg.state.doc.resolve(from);
		if (resolved.depth === 0) {
			const para = Paragraph.create(nodes);
			wg.dispatch({
				changes: { from, to, insert: [para] },
				selection: GardSelection.Text.create({ anchor: from + para.length - 1 }),
			});
			return;
		}

		wg.dispatch({
			changes: { from, to, insert: nodes },
			selection: GardSelection.Text.create({ anchor: from + nodes.reduce((n, el) => n + el.length, 0) }),
		});
	}, []);

	/** Uploads a single file via Pi Roam's `attach` part and returns its `{ machine, path }` without inserting a chip. */
	const uploadFile = useCallback(async (file: File): Promise<{ readonly machine: string; readonly path: string } | undefined> => {
		const attacher = latestRef.current.attachFn;
		if (!attacher) return undefined;
		setUploading((n) => n + 1);
		const controller = new AbortController();
		try {
			const ans = await attacher.upload(file, () => {}, controller.signal);
			if (ans.kind === "landed") {
				const sub = ans.mention.subject as { machine?: string; path?: string } | undefined;
				if (typeof sub?.machine === "string" && typeof sub?.path === "string") {
					return { machine: sub.machine, path: sub.path };
				}
			} else if (ans.kind === "failed") {
				setError(typeof ans.why === "string" ? ans.why : "Upload failed");
			}
			return undefined;
		} catch (err) {
			setError(err instanceof Error ? err.message : "Upload failed");
			return undefined;
		} finally {
			setUploading((n) => Math.max(0, n - 1));
		}
	}, []);

	/** Uploads `files` via the active Pi Roam `attach` part (`Attach.upload`) and inserts their mention chips. */
	const attachFiles = useCallback(
		(files: readonly File[]) => {
			const attacher = latestRef.current.attachFn;
			if (!attacher || files.length === 0) return;
			for (const file of files) {
				setUploading((n) => n + 1);
				const controller = new AbortController();
				const isImage = file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name);
				void attacher
					.upload(file, () => {}, controller.signal)
					.then(
						(ans) => {
							if (ans.kind === "landed") {
								const id = crypto.randomUUID();
								if (isImage) {
									try {
										previewUrlsRef.current.set(id, URL.createObjectURL(file));
									} catch {
										// Ignore object URL errors.
									}
								}
								insertValue([
									{
										kind: "mention",
										id,
										type: ans.mention.type,
										subject: ans.mention.subject as MentionLeafValue["subject"],
										label: ans.mention.label,
									},
								]);
							} else if (ans.kind === "failed") {
								setError(typeof ans.why === "string" ? ans.why : "Upload failed");
							}
						},
						(err) => {
							setError(err instanceof Error ? err.message : "Upload failed");
						},
					)
					.finally(() => setUploading((n) => Math.max(0, n - 1)));
			}
		},
		[insertValue],
	);

	const flashRanges = useCallback((ranges: readonly TextRange[]) => {
		const wg = editorRef.current;
		if (wg === null || ranges.length === 0) return;
		wg.dispatch({ effects: [setFlashRanges.of(ranges)] });
		if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
		flashTimerRef.current = window.setTimeout(() => {
			flashTimerRef.current = null;
			editorRef.current?.dispatch({ effects: [setFlashRanges.of([])] });
		}, 1_150);
	}, []);

	/**
	 * Tightens the current selection (or the entire draft / active paragraph when nothing is selected) via
	 * `ComposerRefiner`, then atomically splices the refined text in place with a word-level green diff flash.
	 */
	const tightenPrompt = useCallback(async () => {
		const wg = editorRef.current;
		const { refiner: curRefiner, refinerAction: curAction, refineModel: curModel } = latestRef.current;
		if (wg === null || curRefiner.kind !== "ready" || isDocEmpty(wg.state.doc)) return;

		const sel = wg.state.selection;
		let targetFrom: number;
		let targetTo: number;

		if (!sel.empty) {
			targetFrom = sel.from;
			targetTo = sel.to;
		} else {
			// Check if the document has any inline MentionLeaf chips; if so, tighten the active paragraph's text
			// without clobbering chips; otherwise tighten the whole document text.
			let hasChips = false;
			wg.state.doc.iterate(0, wg.state.doc.length, (node) => {
				if (node.type === MentionLeaf) {
					hasChips = true;
					return false;
				}
				return undefined;
			});
			if (hasChips) {
				const resolved = wg.state.doc.resolve(sel.head);
				if (resolved.depth < 1) return;
				const enc = resolved.parentAt(resolved.depth);
				targetFrom = enc.before + 1;
				targetTo = enc.after - 1;
				// Ensure the target paragraph itself contains no MentionLeaf chips before replacing.
				let paraHasChip = false;
				wg.state.doc.iterate(targetFrom, targetTo, (node) => {
					if (node.type === MentionLeaf) {
						paraHasChip = true;
						return false;
					}
					return undefined;
				});
				if (paraHasChip) return;
			} else {
				targetFrom = 1;
				targetTo = Math.max(1, wg.state.doc.length - 1);
			}
		}

		const originalText = textBetween(wg.state.doc, targetFrom, targetTo);
		if (originalText.trim() === "") return;

		setRefining(true);
		setError(null);
		wg.dispatch({ effects: [setPendingRefineRange.of({ from: targetFrom, to: targetTo })] });
		try {
			const recentContext = readRecentConversationContext(panelRef.current);
			const res = await curAction.overlap((ctx) =>
				curRefiner.held.plain.refine(
					{ text: originalText, mode: "tighten", recentContext, model: curModel },
					ctx,
				),
			);
			if (res.kind === "failed") {
				setError(res.error);
				return;
			}
			if (!res.value.refined) {
				if (res.value.error) setError(res.value.error);
				return;
			}
			const refined = res.value.text.trim();
			if (refined === "" || refined === originalText.trim()) return;

			const curWg = editorRef.current;
			if (curWg === null || targetTo > curWg.state.doc.length) return;
			// Safety check: if the user edited or sent the draft while tightening was in flight, step aside cleanly.
			if (textBetween(curWg.state.doc, targetFrom, targetTo) !== originalText) return;

			const changedRanges = diffChangedRanges(originalText, refined, targetFrom);
			const paragraphs = refined.split(/\n{2,}/);
			if (!sel.empty || paragraphs.length === 1) {
				curWg.dispatch({
					changes: { from: targetFrom, to: targetTo, insert: [Leaf.text(refined)] },
					selection: GardSelection.Text.create({ anchor: targetFrom + refined.length }),
					effects: [setPendingRefineRange.of(null)],
				});
				if (changedRanges.length > 0) flashRanges(changedRanges);
			} else {
				const nodes = paragraphs.map((p) => Paragraph.create(p ? [Leaf.text(p)] : []));
				curWg.dispatch({
					changes: { from: 0, to: curWg.state.doc.length, insert: nodes },
					selection: GardSelection.Text.create({ anchor: Math.max(1, curWg.state.doc.length - 1) }),
					effects: [setPendingRefineRange.of(null)],
				});
				flashRanges([{ from: 1, to: Math.min(1 + paragraphs[0]!.length, curWg.state.doc.length - 1) }]);
			}
			curWg.focus();
		} finally {
			editorRef.current?.dispatch({ effects: [setPendingRefineRange.of(null)] });
			setRefining(false);
		}
	}, [flashRanges]);

	const handlePickMention = useCallback(
		(
			choice: { readonly type: MentionTypeName; readonly subject: JsonValue; readonly label: string },
			match: ActiveTriggerMatch,
		) => {
			const wg = editorRef.current;
			if (wg === null) return;
			const from = Math.max(0, Math.min(wg.state.doc.length, match.from));
			const to = Math.max(from, Math.min(wg.state.doc.length, match.to));
			const leafVal: MentionLeafValue = {
				id: crypto.randomUUID(),
				type: choice.type,
				subject: choice.subject,
				label: choice.label,
			};
			const nodes: WGNode[] = [MentionLeaf.of(leafVal), Leaf.text(" ")];
			wg.dispatch({
				changes: { from, to, insert: nodes },
				selection: GardSelection.Text.create({
					anchor: from + nodes.reduce((n, el) => n + el.length, 0),
					marks: Mark.none,
				}),
			});
			dismissedTriggerAtRef.current = null;
			setActiveTrigger(null);
			wg.focus();
		},
		[],
	);

	const handlePickText = useCallback((insertText: string, match: ActiveTriggerMatch) => {
		const wg = editorRef.current;
		if (wg === null) return;
		const from = Math.max(0, Math.min(wg.state.doc.length, match.from));
		const to = Math.max(from, Math.min(wg.state.doc.length, match.to));
		wg.dispatch({
			changes: { from, to, insert: [Leaf.text(insertText)] },
			selection: GardSelection.Text.create({ anchor: from + insertText.length, marks: Mark.none }),
		});
		dismissedTriggerAtRef.current = null;
		setActiveTrigger(null);
		wg.focus();
	}, []);

	const handleDrillDown = useCallback((enter: string, match: ActiveTriggerMatch) => {
		const wg = editorRef.current;
		if (wg === null) return;
		const from = Math.max(0, Math.min(wg.state.doc.length, match.from));
		const to = Math.max(from, Math.min(wg.state.doc.length, match.to));
		const nextText = `${match.character}${enter}`;
		wg.dispatch({
			changes: { from, to, insert: [Leaf.text(nextText)] },
			selection: GardSelection.Text.create({ anchor: from + nextText.length, marks: Mark.none }),
		});
		dismissedTriggerAtRef.current = null;
		wg.focus();
	}, []);

	const handleCloseSuggestions = useCallback(() => {
		setActiveTrigger((cur) => {
			if (cur !== null) dismissedTriggerAtRef.current = cur.from;
			return null;
		});
	}, []);

	// Mount Wordgard once on the host div.
	useEffect(() => {
		const mount = mountRef.current;
		if (mount === null) return;

		/** Helper: if caret sits at the end of a ` ```lang ` paragraph, convert it into a syntax-highlighted CodeBlock. */
		const maybeConvertFence = (wg: Wordgard): boolean => {
			const sel = wg.state.selection;
			if (!sel.empty) return false;
			const resolved = wg.state.doc.resolve(sel.head);
			if (resolved.depth < 1) return false;
			const enclosing = resolved.parentAt(resolved.depth);
			if (enclosing.node.type !== Paragraph.type) return false;
			const text = enclosing.node.textContent();
			const m = /^```([a-zA-Z0-9_+-]*)$/.exec(text);
			if (!m) return false;
			const lang = m[1] ?? "";
			const blockMarks = lang ? CodeBlockLanguage.of(lang).addToSet(Mark.none) : Mark.none;
			const start = enclosing.before;
			const end = enclosing.after;
			const atDocEnd = end >= wg.state.doc.length;
			const inserted = atDocEnd
				? [CodeBlock.withMarks(blockMarks).create([]), Paragraph.create([])]
				: [CodeBlock.withMarks(blockMarks).create([])];
			wg.dispatch({
				changes: { from: start, to: end, insert: inserted },
				selection: GardSelection.Text.create({ anchor: start + 1 }),
			});
			return true;
		};

		/** Finds an enclosing `CodeBlock` around `pos` via Wordgard's `Pos.parentAt(d)`. */
		const enclosingCodeBlock = (doc: Plot.Doc, head: number): { readonly node: Plot; readonly pos: number } | null => {
			const resolved = doc.resolve(head);
			for (let d = resolved.depth; d > 0; d -= 1) {
				const p = resolved.parentAt(d);
				if (p.node.type === CodeBlock.type) return { node: p.node, pos: p.before };
			}
			return null;
		};

		/**
		 * Runs the `!command` line under the caret on the session's machine (where the agents' bash runs) and
		 * inserts its output below as a shell code block, in the draft: nothing reaches the model until the
		 * person submits. The command line itself stays in the draft.
		 */
		const runBang = (bang: { readonly command: string; readonly after: number }) => {
			if (bangRunningRef.current) return;
			const {
				props: curProps,
				overlap: curOverlap,
				shell: curShell,
			} = latestRef.current;
			const session = curProps.where.session;
			if (session === undefined) {
				setError(t("bangSessionOnly"));
				return;
			}
			if (curShell.kind !== "ready") {
				setError(t("bangNotReady"));
				return;
			}
			bangRunningRef.current = true;
			const stampAtStart = bangStampRef.current;
			setError(null);
			void curOverlap((ctx) =>
				// The machine runs the command; the composer keeps the output in the draft.
				curShell.held.plain.run({ session, command: bang.command }, ctx),
			).then((result) => {
				bangRunningRef.current = false;
				const curWg = editorRef.current;
				if (curWg === null) return;
				if (result.kind === "failed") {
					setError(result.error);
					return;
				}
				const value = result.value;
				let body = value.output.replace(/\s+$/u, "");
				if (value.truncated) {
					body += `${body === "" ? "" : "\n"}… output truncated to the last ${Math.round(SHELL_OUTPUT_BYTES / 1024)} KB`;
				}
				if (value.timedOut) {
					body += `${body === "" ? "" : "\n"}… timed out after ${Math.round(SHELL_TIMEOUT_MS / 1000)}s (killed)`;
				} else if (value.exitCode !== 0) {
					body += `${body === "" ? "" : "\n"}exit ${value.exitCode}`;
				}
				if (body.trim() === "") body = "(no output)";
				// Insert after the command line if the draft hasn't changed while the command ran; otherwise at
				// the end, so the output never lands in the middle of what was edited.
				const unchanged = bangStampRef.current === stampAtStart;
				if (!unchanged) setError(t("bangDiscarded"));
				const at = unchanged ? Math.min(bang.after, curWg.state.doc.length) : curWg.state.doc.length;
				const lines = body.split("\n");
				const children: WGNode[] = [];
				for (const [index, line] of lines.entries()) {
					if (index > 0) children.push(LineBreak);
					if (line !== "") children.push(Leaf.text(line));
				}
				const block = CodeBlock.withMarks(CodeBlockLanguage.of("shell").addToSet(Mark.none)).create(children);
				const needParagraph = at >= curWg.state.doc.length;
				const inserted = needParagraph ? [block, Paragraph.create([])] : [block];
				const insertedLength = inserted.reduce((sum, node) => sum + node.length, 0);
				curWg.dispatch({
					changes: { from: at, to: at, insert: inserted },
					selection: GardSelection.Text.create({
						anchor: at + insertedLength + (needParagraph ? -1 : 1),
					}),
				});
			});
		};

		runBangRef.current = runBang;

		const sendEnter = KeyBinding.of({
			key: "Enter",
			run: (wg) => {
				if (suggestionKeysRef.current?.pick()) return true;
				if (maybeConvertFence(wg)) return true;
				const bang = bangLineAt(wg.state.doc, wg.state.selection.head);
				if (bang !== null) {
					if (bang.kind === "blocked") {
						setError(t("bangNoMentions"));
						return false;
					}
					runBang(bang);
					return true;
				}
				const cb = enclosingCodeBlock(wg.state.doc, wg.state.selection.head);
				if (cb !== null) {
					const text = cb.node.textContent();
					if (text.endsWith("\n```") || text === "```") {
						const trimLen = text === "```" ? 3 : 4;
						const innerEnd = cb.pos + cb.node.length - 1;
						const afterBlock = cb.pos + cb.node.length;
						const needPara = afterBlock >= wg.state.doc.length;
						wg.dispatch({
							changes: needPara
								? [
										{ from: innerEnd - trimLen, to: innerEnd, insert: [] },
										{ from: afterBlock, to: afterBlock, insert: [Paragraph.create([])] },
									]
								: [{ from: innerEnd - trimLen, to: innerEnd, insert: [] }],
							selection: GardSelection.Text.create({ anchor: afterBlock - trimLen + 1 }),
						});
						return true;
					}
					return false;
				}
				// Enter inserts a newline like any other text line; submission lives on ⌘Enter.
				return false;
			},
		});
		const shiftEnterFence = KeyBinding.of({
			key: "Shift-Enter",
			run: (wg) => maybeConvertFence(wg),
		});
		const suggestionUp = KeyBinding.of({
			key: "ArrowUp",
			run: () => {
				if (suggestionKeysRef.current === null) return false;
				suggestionKeysRef.current.move(-1);
				return true;
			},
		});
		const suggestionTab = KeyBinding.of({
			key: "Tab",
			run: (wg) => {
				if (suggestionKeysRef.current?.tab()) return true;
				const ghost = wg.state.field(ghostTextField);
				if (ghost !== null && ghost.text !== "") {
					const pos = Math.max(0, Math.min(wg.state.doc.length, ghost.pos));
					wg.dispatch({
						changes: { from: pos, to: pos, insert: [Leaf.text(ghost.text)] },
						selection: GardSelection.Text.create({ anchor: pos + ghost.text.length }),
						effects: [setGhostTextEffect.of(null)],
					});
					emitEvent({ kind: "ghost-accept", text: ghost.text });
					return true;
				}
				return false;
			},
		});
		// Pressing ArrowDown moves the open suggestion list if shown; otherwise exits the last line of a CodeBlock
		// (or a trailing gap cursor) cleanly into a real editable Paragraph below it.
		const arrowDownExitCode = KeyBinding.of({
			key: "ArrowDown",
			run: (wg) => {
				if (suggestionKeysRef.current !== null) {
					suggestionKeysRef.current.move(1);
					return true;
				}
				const sel = wg.state.selection;
				if (!sel.empty) return false;
				const resolved = wg.state.doc.resolve(sel.head);
				if (resolved.depth === 0 && sel.head >= wg.state.doc.length) {
					const at = wg.state.doc.length;
					wg.dispatch({
						changes: { from: at, to: at, insert: [Paragraph.create([])] },
						selection: GardSelection.Text.create({ anchor: at + 1 }),
					});
					return true;
				}
				const cb = enclosingCodeBlock(wg.state.doc, sel.head);
				if (cb === null) return false;
				const innerEnd = cb.pos + cb.node.length - 1;
				if (hasLineBreakBetween(wg.state.doc, sel.head, innerEnd)) return false;
				const afterBlock = cb.pos + cb.node.length;
				if (afterBlock >= wg.state.doc.length) {
					wg.dispatch({
						changes: { from: afterBlock, to: afterBlock, insert: [Paragraph.create([])] },
						selection: GardSelection.Text.create({ anchor: afterBlock + 1 }),
					});
					return true;
				}
				wg.dispatch({
					selection: GardSelection.Text.create({ anchor: afterBlock + 1 }),
				});
				return true;
			},
		});
		const modEnterSend = KeyBinding.of({
			key: "Mod-Enter",
			run: () => {
				submit("steer");
				return true;
			},
		});
		const modShiftRefine = KeyBinding.of({
			key: "Shift-Mod-r",
			run: () => {
				void tightenPrompt();
				return true;
			},
		});
		const queueAltEnter = KeyBinding.of({
			key: "Alt-Enter",
			run: () => {
				submit("followUp");
				return true;
			},
		});
		const stopEscape = KeyBinding.of({
			key: "Escape",
			run: (wg) => {
				if (suggestionKeysRef.current !== null) {
					suggestionKeysRef.current.close();
					return true;
				}
				if (latestRef.current.props.stop !== undefined && isDocEmpty(wg.state.doc)) {
					stop();
					return true;
				}
				return false;
			},
		});

		const pasteFiles = Wordgard.pasteHandler.of((_wg, event) => {
			const files = Array.from(event.clipboardData?.files ?? []);
			if (files.length === 0) return false;
			attachFiles(files);
			return true;
		});

		const updateListener = Wordgard.updateListener.of((update) => {
			if (update.docChanged) {
				bangStampRef.current += 1;
				const docEmpty = isDocEmpty(update.state.doc);
				const caret = update.state.selection.head;
				setEmpty(docEmpty);
				saveDraft(latestRef.current.props.draft, update.state.doc);
				emitEvent({
					kind: "change",
					text: textBetween(update.state.doc, 0, update.state.doc.length),
					prefix: textBetween(update.state.doc, 0, caret),
					suffix: textBetween(update.state.doc, caret, update.state.doc.length),
					caret,
					empty: docEmpty,
				});
			}
			const sel = update.state.selection;
			setHasSelection(!sel.empty);
			if (sel.empty && latestRef.current.triggers.length > 0) {
				const found = findActiveTrigger(update.state.doc, sel.head, latestRef.current.triggers);
				if (found !== null && dismissedTriggerAtRef.current === found.from) {
					setActiveTrigger(null);
				} else {
					if (found === null) dismissedTriggerAtRef.current = null;
					setActiveTrigger(found);
				}
			} else {
				setActiveTrigger(null);
			}
		});

		const baseState = GardState.create({
			config: [
				...composerSchemaExtensions(),
				history(),
				wgPlaceholder(props.placeholder ?? t("placeholder")),
				sendEnter,
				shiftEnterFence,
				suggestionUp,
				suggestionTab,
				arrowDownExitCode,
				modEnterSend,
				modShiftRefine,
				queueAltEnter,
				stopEscape,
				pasteFiles,
				updateListener,
			],
		});

		// Restore any persisted draft for this draft key (survives plugin reloads, page refreshes, and navigation).
		const restored = loadSavedDraft(props.draft, baseState);
		const state = restored
			? baseState.update({
					changes: { from: 0, to: baseState.doc.length, insert: restored.content },
				}).state
			: baseState;

		const wg = Wordgard.create({ state, parent: mount });
		editorRef.current = wg;
		setEmpty(isDocEmpty(wg.state.doc));

		return () => {
			if (flashTimerRef.current !== null) {
				window.clearTimeout(flashTimerRef.current);
				flashTimerRef.current = null;
			}
			wg.dom.remove();
			editorRef.current = null;
		};
		// biome-ignore lint/correctness/useExhaustiveDependencies: editor mounts once per composer instance.
	}, []);

	// Register the Wordgard Rich Composer bridge so `rgbkrk.voice` and `rgbkrk.page-annotate` can perform
	// atomic range splices, git-diff word polish flashes, and unified screenshot+notes uploads directly.
	useEffect(() => {
		const triggerFlash = (ranges: readonly TextRange[]) => {
			const wg = editorRef.current;
			if (wg === null || ranges.length === 0) return;
			wg.dispatch({ effects: [setFlashRanges.of(ranges)] });
			if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
			flashTimerRef.current = window.setTimeout(() => {
				flashTimerRef.current = null;
				editorRef.current?.dispatch({ effects: [setFlashRanges.of([])] });
			}, 1_150);
		};

		const handle: RichComposerHandle = {
			appendDictated: (spanId, text) => {
				const wg = editorRef.current;
				const clean = text.trim();
				if (wg === null || clean === "") return false;
				const marks = DictatedMark.addToSet(Mark.none);
				const existing = wg.state.field(trackedSpansField).get(spanId);
				if (existing === undefined) {
					const pos = wg.state.selection.to;
					const beforeText = pos > 1 ? textBetween(wg.state.doc, Math.max(0, pos - 1), pos) : "";
					const prefix = beforeText !== "" && !/\s/.test(beforeText) ? " " : "";
					const inserted = `${prefix}${clean}`;
					const spanStart = pos + prefix.length;
					const spanEnd = pos + inserted.length;
					wg.dispatch({
						changes: { from: pos, to: pos, insert: [Leaf.text(inserted, marks)] },
						selection: GardSelection.Text.create({ anchor: spanEnd }),
						effects: [trackSpanEffect.of({ kind: "set", id: spanId, from: spanStart, to: spanEnd })],
					});
					return true;
				}
				const insertAt = Math.min(wg.state.doc.length, existing.to);
				const inserted = ` ${clean}`;
				const newEnd = insertAt + inserted.length;
				const cursorAtEnd = wg.state.selection.from === insertAt && wg.state.selection.to === insertAt;
				wg.dispatch({
					changes: { from: insertAt, to: insertAt, insert: [Leaf.text(inserted, marks)] },
					...(cursorAtEnd ? { selection: GardSelection.Text.create({ anchor: newEnd }) } : {}),
					effects: [trackSpanEffect.of({ kind: "set", id: spanId, from: existing.from, to: newEnd })],
				});
				return true;
			},
			spliceDictated: (spanId, text, options) => {
				const wg = editorRef.current;
				const clean = text.trim();
				if (wg === null || clean === "") return false;
				const marks = DictatedMark.addToSet(Mark.none);
				const existing = wg.state.field(trackedSpansField).get(spanId);
				if (existing === undefined) {
					const pos = wg.state.selection.to;
					const beforeText = pos > 1 ? textBetween(wg.state.doc, Math.max(0, pos - 1), pos) : "";
					const prefix = beforeText !== "" && !/\s/.test(beforeText) ? " " : "";
					const inserted = `${prefix}${clean}`;
					const spanStart = pos + prefix.length;
					const spanEnd = pos + inserted.length;
					wg.dispatch({
						changes: { from: pos, to: pos, insert: [Leaf.text(inserted, marks)] },
						selection: GardSelection.Text.create({ anchor: spanEnd }),
						effects: [trackSpanEffect.of({ kind: "set", id: spanId, from: spanStart, to: spanEnd })],
					});
					if (options?.flash) triggerFlash([{ from: spanStart, to: spanEnd }]);
					return true;
				}
				const from = Math.max(0, Math.min(wg.state.doc.length, existing.from));
				const to = Math.max(from, Math.min(wg.state.doc.length, existing.to));
				const oldText = textBetween(wg.state.doc, from, to);
				const newEnd = from + clean.length;
				const changedRanges = options?.flash ? diffChangedRanges(oldText, clean, from) : [];
				// Atomic range splice: replaces ONLY [from, to] without hijacking the user's cursor if they're typing elsewhere.
				wg.dispatch({
					changes: { from, to, insert: [Leaf.text(clean, marks)] },
					effects: [trackSpanEffect.of({ kind: "set", id: spanId, from, to: newEnd })],
				});
				if (changedRanges.length > 0) triggerFlash(changedRanges);
				return true;
			},
			finishSpan: (spanId) => {
				editorRef.current?.dispatch({ effects: [trackSpanEffect.of({ kind: "clear", id: spanId })] });
			},
			hasSpan: (spanId) => {
				const wg = editorRef.current;
				if (wg === null) return false;
				const span = wg.state.field(trackedSpansField).get(spanId);
				return span !== undefined && span.from < span.to;
			},
			isEmpty: () => {
				const wg = editorRef.current;
				return wg === null ? true : isDocEmpty(wg.state.doc);
			},
			getTextState: () => {
				const wg = editorRef.current;
				if (wg === null) return { text: "", prefix: "", suffix: "", caret: 1, empty: true };
				const caret = wg.state.selection.head;
				return {
					text: textBetween(wg.state.doc, 0, wg.state.doc.length),
					prefix: textBetween(wg.state.doc, 0, caret),
					suffix: textBetween(wg.state.doc, caret, wg.state.doc.length),
					caret,
					empty: isDocEmpty(wg.state.doc),
				};
			},
			setGhostText: (text) => {
				const wg = editorRef.current;
				if (wg === null) return;
				if (text === null || text === "") {
					wg.dispatch({ effects: [setGhostTextEffect.of(null)] });
					return;
				}
				const sel = wg.state.selection;
				if (!sel.empty) return;
				wg.dispatch({ effects: [setGhostTextEffect.of({ pos: sel.head, text })] });
			},
			subscribe: (listener) => {
				eventListenersRef.current.add(listener);
				return () => {
					eventListenersRef.current.delete(listener);
				};
			},
			attachFiles,
			uploadFile,
			registerPreviewUrl: (chipId, url) => {
				previewUrlsRef.current.set(chipId, url);
			},
			focus: () => {
				editorRef.current?.focus();
			},
		};
		return registerRichComposer(props.where, handle);
	}, [props.where, attachFiles, uploadFile]);

	// Implement Pi Roam's `ComposerHandle` ref so `AttachDrop`, `Quote`, and `SessionComposer` work seamlessly.
	useImperativeHandle(
		props.ref,
		() => ({
			attach: attachFn ? (files) => attachFiles(files) : undefined,
			quote: (quote) => {
				insertValue(quoteMarkdown(quote));
				editorRef.current?.focus();
			},
			insert: (value) => {
				insertValue(value);
				editorRef.current?.focus();
			},
			fill: (text) => {
				const wg = editorRef.current;
				if (wg === null) return;
				const doc = wg.state.schema.doc([Paragraph.create(text === "" ? [] : [Leaf.text(text)])]);
				wg.dispatch({
					changes: { from: 0, to: wg.state.doc.length, insert: doc.content },
					selection: GardSelection.Text.create({ anchor: 1 + text.length }),
				});
				wg.focus();
			},
		}),
		[attachFn, attachFiles, insertValue],
	);

	const slots = props.slots ?? ALL_SLOTS;
	const buttonProps = useMemo<ComposerButtonProps>(
		() => ({
			where: props.where,
			insert: (value) => insertValue(value),
			focus: () => editorRef.current?.focus(),
		}),
		[props.where, insertValue],
	);

	const controlParts = useMemo(() => {
		if (!slots.includes("controls")) return [];
		const out: Extract<ComposerPart, { readonly slot: "controls" }>[] = [];
		for (const { value } of partsRegistry?.values() ?? []) {
			if (value.slot === "controls") out.push(value);
		}
		return out;
	}, [partsRegistry, slots]);

	const footerParts = useMemo(() => {
		if (!slots.includes("footer")) return [];
		const out: Extract<ComposerPart, { readonly slot: "footer" }>[] = [];
		for (const { value } of partsRegistry?.values() ?? []) {
			if (value.slot === "footer") out.push(value);
		}
		return out;
	}, [partsRegistry, slots]);

	const belowParts = useMemo(() => {
		if (!slots.includes("below")) return [];
		const out: Extract<ComposerPart, { readonly slot: "below" }>[] = [];
		for (const { value } of partsRegistry?.values() ?? []) {
			if (value.slot === "below") out.push(value);
		}
		return out;
	}, [partsRegistry, slots]);

	const findChipById = useCallback((id: string): MentionLeafValue | undefined => {
		const wg = editorRef.current;
		if (wg === null) return undefined;
		let found: MentionLeafValue | undefined;
		wg.state.doc.iterate(0, wg.state.doc.length, (node) => {
			if (found !== undefined) return false;
			if (node.type === MentionLeaf) {
				const v = (node as Leaf<MentionLeafValue>).param;
				if (v.id === id) {
					found = v;
					return false;
				}
			}
			return undefined;
		});
		return found;
	}, []);

	const onEditorMouseOver = useCallback(
		(event: MouseEvent<HTMLDivElement>) => {
			const chipEl = (event.target as Element | null)?.closest("[data-wg-mention-id]");
			if (!(chipEl instanceof HTMLElement)) {
				setHoveredChip(null);
				return;
			}
			const id = chipEl.getAttribute("data-wg-mention-id");
			if (!id) return;
			const chip = findChipById(id);
			if (chip === undefined) return;
			const imageUrl = previewUrlsRef.current.get(id);
			const isAnnotation =
				chip.type === "rgbkrk.add-to-chat.annotation" || chip.type === "rgbkrk.page-annotate.notes";
			if (imageUrl === undefined && !isAnnotation) {
				setHoveredChip(null);
				return;
			}
			const rect = chipEl.getBoundingClientRect();
			const vw = typeof window === "undefined" ? 1024 : window.innerWidth;
			const left = Math.max(170, Math.min(vw - 170, rect.left + rect.width / 2));
			const top = Math.max(16, rect.top - 8);
			setHoveredChip({ chip, imageUrl, top, left });
		},
		[findChipById],
	);

	const onEditorMouseLeave = useCallback(() => {
		setHoveredChip(null);
	}, []);

	const onFilePick = (event: ChangeEvent<HTMLInputElement>) => {
		const files = Array.from(event.target.files ?? []);
		event.target.value = "";
		if (files.length > 0) attachFiles(files);
	};

	const stoppable = props.stop !== undefined;

	return (
		<ElanorComposer.Root onAttach={(files) => attachFiles(files)} toText={() => ""}>
			<div className={styles.panel} data-composer="" data-rich-composer="" ref={panelRef}>
				{slots.includes("attach") ? <AttachBridge onAttachReady={setAttachFn} where={props.where} /> : null}

				{props.header !== undefined || props.notice !== undefined || error !== null ? (
					<div className={styles.notices} onMouseDown={keepFocus}>
						{props.header}
						{props.notice !== undefined ? (
							<Notice.Root data-notice="negative" onClose={props.notice.onClose} semantic="negative">
								<Notice.Icon />
								<Notice.Title>{props.notice.text}</Notice.Title>
								<Notice.Close aria-label={t("close")} />
							</Notice.Root>
						) : null}
						{error !== null ? (
							<Notice.Root data-notice="negative" onClose={() => setError(null)} semantic="negative">
								<Notice.Icon />
								<Notice.Title>{error}</Notice.Title>
								<Notice.Close aria-label={t("close")} />
							</Notice.Root>
						) : null}
					</div>
				) : null}

				<div className={styles.field} data-composer-field="">
					{slots.includes("suggestions") && activeTrigger !== null ? (
						<WordgardSuggestions
							entries={suggestionEntries}
							keyHandlerRef={suggestionKeysRef}
							match={activeTrigger}
							onClose={handleCloseSuggestions}
							onDrillDown={handleDrillDown}
							onPickMention={handlePickMention}
							onPickText={handlePickText}
							where={props.where}
						/>
					) : null}
					{/* biome-ignore lint/a11y/noStaticElementInteractions: delegated hover preview for inline mention chips. */}
					<div
						className={styles.editorHost}
						onMouseLeave={onEditorMouseLeave}
						onMouseOver={onEditorMouseOver}
						ref={mountRef}
					/>
					<div className={styles.controls} onMouseDown={keepFocus}>
						<div className={styles.controlsStart}>
							{attachFn !== undefined ? (
								<>
									<input
										className={styles.hiddenInput}
										multiple
										onChange={onFilePick}
										ref={fileInputRef}
										type="file"
									/>
									<IconButton
										aria-label={t("attach")}
										data-composer-attach=""
										hierarchy="tertiary"
										onClick={() => fileInputRef.current?.click()}
									>
										<AddIcon />
									</IconButton>
								</>
							) : null}
							{uploading > 0 ? <span className={styles.uploading}>{t("uploading")}</span> : null}
						</div>
						<div className={styles.controlsEnd}>
							{!empty ? (
								<Tooltip.Root>
									<Tooltip.Trigger
										render={
											<IconButton
												aria-label={hasSelection ? t("tightenSelection") : t("tighten")}
												className={refining ? styles.refiningBtn : undefined}
												data-composer-tighten=""
												disabled={refining || refiner.kind !== "ready"}
												hierarchy="tertiary"
												onClick={() => void tightenPrompt()}
											>
												<AutoAwesomeIcon />
											</IconButton>
										}
									/>
									<Tooltip.Portal>
										<Tooltip.Positioner>
											<Tooltip.Popup>
												{refining ? t("tightening") : hasSelection ? t("tightenSelection") : t("tighten")}
											</Tooltip.Popup>
										</Tooltip.Positioner>
									</Tooltip.Portal>
								</Tooltip.Root>
							) : null}
							{controlParts.map(({ part, component: Part }) => (
								<span className={styles.entry} key={part}>
									<Part {...buttonProps} />
								</span>
							))}
							{stoppable && empty ? (
								<IconButton
									aria-label={t("stop")}
									data-composer-stop=""
									hierarchy="tertiary"
									onClick={stop}
								>
									<StopCircleIcon />
								</IconButton>
							) : (
								<IconButton
									aria-label={t("send")}
									data-composer-send=""
									disabled={empty}
									hierarchy="primary"
									onClick={() => submit("steer")}
								>
									<ArrowUpwardIcon />
								</IconButton>
							)}
						</div>
					</div>
				</div>

				{props.footer !== undefined || footerParts.length > 0 ? (
					<div className={styles.footer} data-composer-footer="">
						{footerParts.map(({ part, component: Part }) => (
							<span className={styles.entry} key={part}>
								<Part {...buttonProps} />
							</span>
						))}
						{props.footer}
					</div>
				) : null}

				{belowParts.length > 0 ? (
					<div className={styles.below} data-composer-below="">
						{belowParts.map(({ part, component: Part }) => (
							<span className={styles.entry} key={part}>
								<Part {...buttonProps} />
							</span>
						))}
					</div>
				) : null}

				{hoveredChip !== null && typeof document !== "undefined"
					? createPortal(
							<div
								className={styles.hoverPreview}
								data-wg-chip-preview=""
								style={{ top: hoveredChip.top, left: hoveredChip.left }}
							>
								{hoveredChip.chip.type === "rgbkrk.page-annotate.notes" ? (
									(() => {
										const sub = hoveredChip.chip.subject as {
											items?: Array<{ number?: number; note?: string }>;
										};
										const items = sub.items ?? [];
										return (
											<>
												{hoveredChip.imageUrl !== undefined ? (
													<img
														alt={hoveredChip.chip.label}
														className={styles.hoverImage}
														src={hoveredChip.imageUrl}
													/>
												) : null}
												{items.length > 0 ? (
													<ul className={styles.hoverList}>
														{items.slice(0, 6).map((item, idx) => (
															<li key={item.number ?? idx}>
																<strong>{item.number ?? idx + 1}.</strong> {item.note || "(no comment)"}
															</li>
														))}
													</ul>
												) : null}
											</>
										);
									})()
								) : hoveredChip.imageUrl !== undefined ? (
									<>
										<img alt={hoveredChip.chip.label} className={styles.hoverImage} src={hoveredChip.imageUrl} />
										<span className={styles.hoverCaption}>{hoveredChip.chip.label}</span>
									</>
								) : hoveredChip.chip.type === "rgbkrk.add-to-chat.annotation" ? (
									(() => {
										const sub = hoveredChip.chip.subject as { quote?: string; note?: string };
										return (
											<>
												{sub.quote ? <blockquote className={styles.hoverQuote}>{sub.quote}</blockquote> : null}
												{sub.note ? <p className={styles.hoverNote}>{sub.note}</p> : null}
											</>
										);
									})()
								) : hoveredChip.chip.type === "rgbkrk.page-annotate.notes" ? (
									(() => {
										const sub = hoveredChip.chip.subject as {
											items?: Array<{ number?: number; note?: string }>;
										};
										const items = sub.items ?? [];
										return (
											<ul className={styles.hoverList}>
												{items.slice(0, 6).map((item, idx) => (
													<li key={item.number ?? idx}>
														<strong>{item.number ?? idx + 1}.</strong> {item.note || "(no comment)"}
													</li>
												))}
											</ul>
										);
									})()
								) : null}
							</div>,
							document.body,
						)
					: null}
			</div>
		</ElanorComposer.Root>
	);
}
