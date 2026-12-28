// The Add to chat plugin's web facet:
// 1. Observes text selections inside assistant messages (`[data-transcript-answer]`) within a session's conversation.
// 2. Shows a floating "Add to chat" button near the selection; clicking it opens an inline composer at the bubble area.
// 3. Submitting inserts an annotation mention chip into the session's composer, expanded for the agent on send.

import { Button, Chip, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ChatBubbleIcon, CloseIcon, createPortal, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ChipProps, type LookProps, type MentionChip, mentionType } from "@earendil-works/pi-roam/v1/web/mentions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useRef, useState } from "react";
import { MiniWordgardEditor } from "../shared/MiniWordgardEditor.tsx";
import { registerSelectionAction, type SelectionPayload } from "../shared/selection-bar.ts";
import { UnifiedSelectionToolbar } from "../shared/SelectionToolbar.tsx";
import styles from "./annotator.module.css";
import {
	ANNOTATION_TEXT_MAX,
	AnnotationMention,
	type AnnotationSource,
	type AnnotationSubject,
	formatAnnotationExpansion,
	formatAnnotationLabel,
	formatContextBadge,
	singleLine,
	truncate,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { addToChatPlugin } from "./plugin.ts";

/** Viewport padding (px) for keeping the floating button and inline composer on screen. */
const VIEWPORT_MARGIN = 12;

/** Approximate width and height of the inline composer popover for viewport clamping. */
const POPOVER_WIDTH = 360;
const POPOVER_HEIGHT = 210;

type AnchorRect = {
	readonly top: number;
	readonly bottom: number;
	readonly left: number;
	readonly width: number;
};

type SelectionContext = {
	readonly source: AnnotationSource;
	readonly language?: string | undefined;
	readonly lineStart?: number | undefined;
	readonly lineEnd?: number | undefined;
	readonly tool?: string | undefined;
	readonly filePath?: string | undefined;
};

type AnnotatorMode =
	| { readonly kind: "idle" }
	| { readonly kind: "trigger"; readonly payload: SelectionPayload; readonly ctx: SelectionContext }
	| {
			readonly kind: "compose";
			readonly answer: Element | null;
			readonly key: string;
			readonly quote: string;
			readonly rect: AnchorRect;
			readonly ctx: SelectionContext;
	  };

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	mentionType(self, AnnotationMention, {
		title: messages.message("annotationTitle"),
		icon: ChatBubbleIcon,
		chip: AnnotationChip,
		look: {
			shows: () => true,
			component: AnnotationLook,
		},
		describe: () => messages.message("describeAnnotation"),
		dragText: (subject) => formatAnnotationExpansion(subject),
	});
	composerPart(self, {
		slot: "footer",
		part: addToChatPlugin.id("annotator"),
		component: SelectionAnnotator,
	});
});

/** How an annotation chip draws in the composer and in sent transcript messages. */
export function AnnotationChip({ subject, WithTooltip }: ChipProps<AnnotationSubject>) {
	const quotePreview = truncate(singleLine(subject.quote), 36);
	const cleanNote = singleLine(subject.note);
	const notePreview = cleanNote === "" ? "" : truncate(cleanNote, 52);
	const tooltip =
		cleanNote === ""
			? `“${truncate(subject.quote.trim(), 280)}”`
			: `“${truncate(subject.quote.trim(), 220)}”\n\n${truncate(subject.note.trim(), 280)}`;
	return (
		<WithTooltip
			render={
				<Chip.Root
					data-add-to-chat-chip=""
					data-chip-kind="mention"
					data-mention-type={AnnotationMention.name}
					density="compact"
					semantic="neutral"
					variant="soft"
				/>
			}
			tooltip={tooltip}
		>
			<Chip.Icon>
				<ChatBubbleIcon />
			</Chip.Icon>
			<Chip.Label>{notePreview === "" ? `“${quotePreview}”` : `“${quotePreview}” — ${notePreview}`}</Chip.Label>
		</WithTooltip>
	);
}

/** Quick look shown when clicking a sent annotation chip in the transcript. */
function AnnotationLook({ subject, ended }: LookProps<AnnotationSubject>) {
	const { t } = useMessages(messages);
	useEffect(() => {
		const onKey = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") ended("closed");
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [ended]);
	return createPortal(
		<div
			className={styles.lookBackdrop}
			data-add-to-chat-look=""
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) ended("closed");
			}}
			role="presentation"
		>
			<div aria-label={t("annotationTitle")} className={styles.lookCard} role="dialog">
				<div className={styles.lookHeader}>
					<span className={styles.lookTitle}>
						<ChatBubbleIcon />
						{t("annotationTitle")}
					</span>
					<IconButton aria-label={t("close")} hierarchy="tertiary" onClick={() => ended("closed")}>
						<CloseIcon />
					</IconButton>
				</div>
				<blockquote className={styles.lookQuote}>{subject.quote}</blockquote>
				{subject.note.trim() === "" ? null : <p className={styles.lookNote}>{subject.note}</p>}
			</div>
		</div>,
		document.body,
	);
}

/** Returns the nearest Element for a DOM Node (handling text nodes). */
function elementOf(node: Node | null): Element | null {
	if (node === null) return null;
	return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

/** Extracts code language, 1-indexed line range, and optional tool/file context from the DOM around `range`. */
function extractSelectionContext(range: Range, startEl: Element): SelectionContext {
	const toolEl = startEl.closest("[data-transcript-nested], [data-transcript-script], [data-transcript-step]");
	const preEl = startEl.closest("pre");
	const codeEl = startEl.closest("code") ?? preEl?.querySelector("code") ?? null;

	// Detect code language from class (`language-ts`), data attribute, or code-block header.
	let language: string | undefined;
	const langAttr = preEl?.getAttribute("data-language") ?? codeEl?.getAttribute("data-language");
	if (langAttr) {
		language = langAttr.trim().slice(0, 48);
	} else if (codeEl) {
		const m = /\blanguage-([a-zA-Z0-9_+-]+)\b/.exec(codeEl.className);
		if (m?.[1]) language = m[1].slice(0, 48);
	}

	// Compute 1-indexed lineStart/lineEnd inside `<pre>` when selecting lines in a code block or tool output.
	let lineStart: number | undefined;
	let lineEnd: number | undefined;
	if (preEl !== null) {
		try {
			const beforeRange = preEl.ownerDocument.createRange();
			beforeRange.selectNodeContents(preEl);
			beforeRange.setEnd(range.startContainer, range.startOffset);
			const prefixText = beforeRange.toString();
			lineStart = prefixText.split("\n").length;
			const selectedLines = range.toString().replace(/\n$/, "").split("\n").length;
			lineEnd = lineStart + Math.max(0, selectedLines - 1);
		} catch {
			// Ignore range measurement errors across exotic DOM structures.
		}
	}

	// Detect tool name and any displayed file path inside a tool card.
	let tool: string | undefined;
	let filePath: string | undefined;
	if (toolEl !== null) {
		const nested = toolEl.getAttribute("data-transcript-nested");
		if (nested) tool = nested.slice(0, 120);
		else if (toolEl.hasAttribute("data-transcript-script")) tool = "codemode";
		const pathChip = toolEl.querySelector("[data-path-chip], [data-mention-type='pi.files.file']");
		const chipText = pathChip?.textContent?.replace(/^@/, "").trim();
		if (chipText) filePath = chipText.slice(0, 400);
	}

	const source: AnnotationSource = toolEl !== null ? "tool" : preEl !== null ? "code" : "answer";
	return { source, language, lineStart, lineEnd, tool, filePath };
}

/**
 * Reads the current browser selection if and only if it is non-empty and lies inside an assistant answer
 * (`[data-transcript-answer]`), code block, or tool-call output card belonging to `container`.
 */
export function readAnswerSelection(
	doc: Document,
	container: Element,
): { readonly payload: SelectionPayload; readonly ctx: SelectionContext } | undefined {
	const selection = doc.getSelection();
	if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return undefined;
	const text = selection.toString().trim();
	if (text === "") return undefined;
	const range = selection.getRangeAt(0);
	const startEl = elementOf(range.startContainer);
	const endEl = elementOf(range.endContainer);
	if (startEl === null || endEl === null) return undefined;
	const selector =
		"[data-transcript-answer], [data-transcript-nested], [data-transcript-script], [data-transcript-step]";
	const startHost = startEl.closest(selector);
	const endHost = endEl.closest(selector);
	if (startHost === null || endHost === null) return undefined;
	if (!container.contains(startHost) || !container.contains(endHost)) return undefined;
	const ctx = extractSelectionContext(range, startEl);
	const rect = range.getBoundingClientRect();
	let anchorRect: AnchorRect;
	if (rect.width === 0 && rect.height === 0) {
		const first = range.getClientRects().item(0);
		if (first === null) return undefined;
		anchorRect = { top: first.top, bottom: first.bottom, left: first.left, width: first.width };
	} else {
		anchorRect = { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width };
	}
	return {
		payload: {
			quote: text.slice(0, ANNOTATION_TEXT_MAX),
			answerText: (startHost.textContent ?? "").trim().slice(0, 6_000),
			rect: anchorRect,
			range,
			startEl,
		},
		ctx,
	};
}

/** Computes fixed viewport coordinates for the floating "Add to chat" pill. */
function triggerPosition(rect: AnchorRect): { readonly top: number; readonly left: number } {
	const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
	const center = rect.left + rect.width / 2;
	const left = Math.max(72, Math.min(viewportWidth - 72, center));
	const above = rect.top - 40;
	const top = above >= VIEWPORT_MARGIN ? above : rect.bottom + 8;
	return { top, left };
}

/** Computes fixed viewport coordinates for the inline composer card at the bubble area. */
function popoverPosition(rect: AnchorRect): { readonly top: number; readonly left: number } {
	const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
	const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight;
	const width = Math.min(POPOVER_WIDTH, viewportWidth - VIEWPORT_MARGIN * 2);
	const center = rect.left + rect.width / 2;
	const left = Math.max(VIEWPORT_MARGIN, Math.min(viewportWidth - width - VIEWPORT_MARGIN, center - width / 2));
	const preferBelow = rect.bottom + 8;
	const top =
		preferBelow + POPOVER_HEIGHT <= viewportHeight - VIEWPORT_MARGIN
			? preferBelow
			: Math.max(VIEWPORT_MARGIN, rect.top - POPOVER_HEIGHT - 8);
	return { top, left };
}

/**
 * Mounted inside every session's composer footer (invisible anchor): watches text selection inside its conversation's
 * assistant messages, renders the floating "Add to chat" trigger and inline composer, and inserts the resulting
 * annotation chip into this conversation's composer.
 */
export function SelectionAnnotator({ where, insert }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const anchorRef = useRef<HTMLSpanElement>(null);
	const popoverRef = useRef<HTMLDivElement>(null);
	const draggingRef = useRef(false);
	const [mode, setMode] = useState<AnnotatorMode>({ kind: "idle" });
	const [note, setNote] = useState("");
	const modeRef = useRef(mode);
	modeRef.current = mode;

	const enabled = where.session !== undefined;
	const sessionKey = `${where.workspace}:${where.session ?? ""}:${where.conversation ?? ""}`;

	useEffect(() => {
		if (!enabled) return;
		return registerSelectionAction({
			id: "add-to-chat",
			sessionKey,
			label: t("addToChat"),
			icon: ChatBubbleIcon,
			order: 10,
			onTrigger: (payload) => {
				const ctx = extractSelectionContext(payload.range, payload.startEl);
				setNote("");
				setMode({
					kind: "compose",
					answer: payload.startEl.closest('[data-transcript-answer="final"]'),
					key: sessionKey,
					quote: payload.quote,
					rect: payload.rect,
					ctx,
				});
			},
		});
	}, [enabled, sessionKey, t]);

	// Optional local reading companion: bind to the originating pane, never the portal document.
	useEffect(() => {
		if (mode.kind !== "compose" || mode.key !== sessionKey || mode.ctx.source !== "answer" || !mode.answer) return;
		const pane = anchorRef.current?.closest("[data-attach-drop]");
		if (!pane?.contains(mode.answer)) return;
		const target = (
			pane as unknown as Record<
				symbol,
				{ open: (key: string, answer: Element, quote: string) => ((note: string | null) => void) | undefined }
			>
		)[Symbol.for("rgbkrk.annotation-reader.v1")];
		const receive = target?.open(sessionKey, mode.answer, mode.quote);
		if (!receive) return;
		noteReader.current = receive;
		return () => {
			noteReader.current = undefined;
			receive(null);
		};
	}, [mode, sessionKey]);
	const noteReader = useRef<((note: string | null) => void) | undefined>(undefined);
	const syncSelection = useCallback(() => {
		if (!enabled || modeRef.current.kind === "compose") return;
		const anchor = anchorRef.current;
		if (anchor === null) return;
		const container = anchor.closest("[data-attach-drop]");
		if (container === null) return;
		const found = readAnswerSelection(anchor.ownerDocument, container);
		if (found === undefined) {
			setMode((now) => (now.kind === "trigger" ? { kind: "idle" } : now));
			return;
		}
		setMode({ kind: "trigger", payload: found.payload, ctx: found.ctx });
	}, [enabled]);

	useEffect(() => {
		if (!enabled) return;
		const anchor = anchorRef.current;
		if (anchor === null) return;
		const doc = anchor.ownerDocument;
		const container = anchor.closest("[data-attach-drop]");

		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Element | null;
			if (target?.closest("[data-add-to-chat-ui]") !== null) return;
			draggingRef.current = true;
			if (modeRef.current.kind === "compose") {
				setMode({ kind: "idle" });
				setNote("");
			}
		};

		const onPointerUp = () => {
			if (!draggingRef.current) return;
			draggingRef.current = false;
			syncSelection();
		};

		const onSelectionChange = () => {
			if (draggingRef.current || modeRef.current.kind === "compose") return;
			syncSelection();
		};

		const onKeyUp = () => {
			if (modeRef.current.kind === "compose") return;
			syncSelection();
		};

		const onScroll = () => {
			if (modeRef.current.kind === "trigger") {
				syncSelection();
			}
		};

		doc.addEventListener("pointerdown", onPointerDown, true);
		doc.addEventListener("pointerup", onPointerUp, true);
		doc.addEventListener("selectionchange", onSelectionChange);
		doc.addEventListener("keyup", onKeyUp);
		container?.addEventListener("scroll", onScroll, { capture: true, passive: true });
		return () => {
			doc.removeEventListener("pointerdown", onPointerDown, true);
			doc.removeEventListener("pointerup", onPointerUp, true);
			doc.removeEventListener("selectionchange", onSelectionChange);
			doc.removeEventListener("keyup", onKeyUp);
			container?.removeEventListener("scroll", onScroll, true);
		};
	}, [enabled, syncSelection]);

	const close = useCallback(() => {
		setMode({ kind: "idle" });
		setNote("");
	}, []);

	const submit = useCallback(() => {
		if (mode.kind !== "compose") return;
		const quote = mode.quote.trim().slice(0, ANNOTATION_TEXT_MAX);
		if (quote === "") {
			close();
			return;
		}
		const trimmedNote = note.trim().slice(0, ANNOTATION_TEXT_MAX);
		const subject: AnnotationSubject = {
			quote,
			note: trimmedNote,
			...(mode.ctx.source !== "answer" ? { source: mode.ctx.source } : {}),
			...(mode.ctx.language ? { language: mode.ctx.language } : {}),
			...(mode.ctx.lineStart !== undefined ? { lineStart: mode.ctx.lineStart } : {}),
			...(mode.ctx.lineEnd !== undefined ? { lineEnd: mode.ctx.lineEnd } : {}),
			...(mode.ctx.tool ? { tool: mode.ctx.tool } : {}),
			...(mode.ctx.filePath ? { filePath: mode.ctx.filePath } : {}),
		};
		const chip: MentionChip = {
			kind: "mention",
			id: crypto.randomUUID(),
			type: AnnotationMention.name,
			subject,
			label: formatAnnotationLabel(quote, trimmedNote, mode.ctx),
		};
		insert([chip]);
		anchorRef.current?.ownerDocument.getSelection()?.removeAllRanges();
		close();
	}, [mode, note, insert, close]);

	if (!enabled) return null;

	const portalTarget =
		anchorRef.current?.ownerDocument.body ?? (typeof document === "undefined" ? null : document.body);

	return (
		<>
			<span className={styles.anchor} data-add-to-chat-anchor="" ref={anchorRef} />
			{mode.kind === "trigger" ? (
				<UnifiedSelectionToolbar
					ownerId="add-to-chat"
					payload={mode.payload}
					portalTarget={portalTarget}
					sessionKey={sessionKey}
				/>
			) : null}
			{portalTarget !== null && mode.kind === "compose"
				? createPortal(
						<div
							aria-label={t("addToChat")}
							className={styles.popover}
							data-add-to-chat-composer=""
							data-add-to-chat-ui=""
							ref={popoverRef}
							role="dialog"
							style={popoverPosition(mode.rect)}
						>
							{formatContextBadge(mode.ctx) ? (
								<span className={styles.contextBadge} data-add-to-chat-context="">
									{formatContextBadge(mode.ctx)}
								</span>
							) : null}
							<blockquote className={styles.quote} data-add-to-chat-quote="">
								{mode.quote}
							</blockquote>
							<MiniWordgardEditor
								ariaLabel={t("noteLabel")}
								autoFocus
								onCancel={close}
								onChange={(value) => {
									setNote(value);
									noteReader.current?.(value);
								}}
								onSubmit={submit}
								placeholder={t("placeholder")}
							/>
							<div className={styles.actions}>
								<span className={styles.hint}>{t("shortcutHint")}</span>
								<div className={styles.buttons}>
									<Button density="compact" hierarchy="tertiary" onClick={close}>
										{t("cancel")}
									</Button>
									<Button data-add-to-chat-submit="" density="compact" onClick={submit}>
										{t("add")}
									</Button>
								</div>
							</div>
						</div>,
						portalTarget,
					)
				: null}
		</>
	);
}
