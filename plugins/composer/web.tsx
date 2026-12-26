// The Rich Composer plugin's web facet: replaces Pi Roam's `Composer` component token with a Wordgard rich-text
// editor supporting Markdown blocks, inline mention/annotation/file chips, editable dictated spans, and atomic
// range splices with exact-span polish shimmer decorations.

import { Composer as ElanorComposer, IconButton, Notice } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import type { SendPart, SendTo, WhenBusy } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	ArrowUpwardIcon,
	Components,
	componentOf,
	createPortal,
	StopCircleIcon,
	useAction,
	useMessages,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import {
	type Attach,
	type AttachReport,
	Composer,
	type ComposerButtonProps,
	type ComposerPart,
	ComposerParts,
	type ComposerProps,
	type ComposerSegment,
	type Quote,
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
} from "react";
import { Leaf, Mark, type Token } from "wordgard/doc";
import { KeyBinding, placeholder as wgPlaceholder, Wordgard } from "wordgard/editor";
import { history } from "wordgard/history";
import { GardSelection, GardState } from "wordgard/state";
import { Paragraph } from "wordgard/types";
import { type RichComposerHandle, registerRichComposer } from "./bridge.ts";
import styles from "./composer.module.css";
import { messages } from "./messages.ts";
import {
	composerSchemaExtensions,
	DictatedMark,
	diffChangedRanges,
	docToSendParts,
	isDocEmpty,
	MentionLeaf,
	type MentionLeafValue,
	setFlashRanges,
	type TextRange,
	textBetween,
	trackedSpansField,
	trackSpanEffect,
} from "./schema.ts";

const ALL_SLOTS: readonly ComposerPart["slot"][] = ["controls", "footer", "below", "suggestions", "attach"];

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(Components, [componentOf(Composer, WordgardComposer, { replaces: true })]);
});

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

	const mountRef = useRef<HTMLDivElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const editorRef = useRef<Wordgard | null>(null);
	const flashTimerRef = useRef<number | null>(null);
	const previewUrlsRef = useRef(new Map<string, string>());

	const [empty, setEmpty] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [uploading, setUploading] = useState(0);
	const [attachFn, setAttachFn] = useState<Attach | undefined>(undefined);
	const [hoveredChip, setHoveredChip] = useState<{
		readonly chip: MentionLeafValue;
		readonly imageUrl?: string | undefined;
		readonly top: number;
		readonly left: number;
	} | null>(null);

	useEffect(() => {
		const urls = previewUrlsRef.current;
		return () => {
			for (const url of urls.values()) URL.revokeObjectURL(url);
			urls.clear();
		};
	}, []);

	const latestRef = useRef({ props, overlap, attachFn });
	useLayoutEffect(() => {
		latestRef.current = { props, overlap, attachFn };
	});

	const clearDoc = useCallback((wg: Wordgard) => {
		const emptyDoc = wg.state.schema.doc([Paragraph.create([])]);
		wg.dispatch({
			changes: { from: 0, to: wg.state.doc.length, insert: emptyDoc.content },
			selection: GardSelection.Text.create({ anchor: 1 }),
			effects: [setFlashRanges.of([]), trackSpanEffect.of({ kind: "clearAll" })],
		});
		setEmpty(true);
	}, []);

	const submit = useCallback(
		(whenBusy: WhenBusy = "steer", to?: SendTo) => {
			const wg = editorRef.current;
			if (wg === null) return;
			if (isDocEmpty(wg.state.doc)) return;
			const sendParts: readonly SendPart[] = docToSendParts(wg.state.doc);
			if (sendParts.length === 0) return;

			const { props: curProps, overlap: curOverlap } = latestRef.current;
			const how = { whenBusy, to: to ?? (curProps.chat?.on ? "people" : "agent") };
			const prevDoc = wg.state.doc;

			clearDoc(wg);
			curProps.notice?.onClose();
			setError(null);

			void curOverlap((ctx) => curProps.send(sendParts, how, ctx)).then((result) => {
				if (result.kind === "failed") {
					setError(result.error);
					// Restore the unsent doc if the composer is still empty.
					const curWg = editorRef.current;
					if (curWg !== null && isDocEmpty(curWg.state.doc)) {
						curWg.dispatch({
							changes: { from: 0, to: curWg.state.doc.length, insert: prevDoc.content },
						});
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

		const nodes: Token[] = [];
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

	// Mount Wordgard once on the host div.
	useEffect(() => {
		const mount = mountRef.current;
		if (mount === null) return;

		const sendEnter = KeyBinding.of({
			key: "Enter",
			run: () => {
				submit("steer");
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
				setEmpty(isDocEmpty(update.state.doc));
			}
		});

		const state = GardState.create({
			config: [
				...composerSchemaExtensions(),
				history(),
				wgPlaceholder(props.placeholder ?? t("placeholder")),
				sendEnter,
				queueAltEnter,
				stopEscape,
				pasteFiles,
				updateListener,
			],
		});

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
			<div className={styles.panel} data-composer="" data-rich-composer="">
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
