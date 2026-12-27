// The Page Annotate plugin's web facet:
// Adds an "Annotate page" control to every session composer (and ⌘K command). Opening it overlays a live annotation
// canvas right over Pi Roam where you can rapid-fire place boxes, arrows, pins, or freehand marks, type a comment
// immediately, hit Enter to store, then attach the annotated PNG screenshot + structured notes to the composer.

import { Button, Chip, Composer, IconButton, TextArea, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, type JsonValue, Translations } from "@earendil-works/pi-roam/v1";
import {
	CloseIcon,
	type Command,
	command,
	createPortal,
	DeleteIcon,
	DrawIcon,
	UndoIcon,
	useCommand,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type ChipProps, type LookProps, type MentionChip, mentionType } from "@earendil-works/pi-roam/v1/web/mentions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type KeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	badgePointOf,
	captureAnnotatedScreenshot,
	type DrawnAnnotation,
	describeElementAt,
	type Point,
	type Rect,
	rectFromPoints,
} from "./capture.ts";
import {
	ANNOTATION_INK,
	formatPageAnnotationsExpansion,
	formatPageAnnotationsLabel,
	type PageAnnotationItem,
	PageAnnotationsMention,
	type PageAnnotationsSubject,
} from "./contract.ts";
import { getRichComposer } from "../composer/bridge.ts";
import { messages } from "./messages.ts";
import styles from "./overlay.module.css";
import { pageAnnotatePlugin } from "./plugin.ts";

type ToolKind = "box" | "arrow" | "pin" | "draw" | "crop";

const AnnotatePageCommand: Command = {
	id: pageAnnotatePlugin.id("open"),
	title: messages.message("annotatePage"),
	icon: DrawIcon,
};

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, AnnotatePageCommand);
	mentionType(self, PageAnnotationsMention, {
		title: messages.message("title"),
		icon: DrawIcon,
		chip: PageAnnotationsChip,
		look: {
			shows: () => true,
			component: PageAnnotationsLook,
		},
		describe: () => messages.message("describe"),
		dragText: (subject) => formatPageAnnotationsExpansion(subject),
	});
	composerPart(self, {
		slot: "controls",
		part: pageAnnotatePlugin.id("button"),
		component: AnnotatePageButton,
	});
});

/** Chip shown in the composer and sent transcript for structured page annotations. */
function PageAnnotationsChip({ subject, WithTooltip }: ChipProps<PageAnnotationsSubject>) {
	const label = formatPageAnnotationsLabel(subject.items);
	const tooltip = formatPageAnnotationsExpansion(subject).slice(0, 480);
	return (
		<WithTooltip
			render={
				<Chip.Root
					data-chip-kind="mention"
					data-mention-type={PageAnnotationsMention.name}
					data-page-annotate-chip=""
					density="compact"
					semantic="neutral"
					variant="soft"
				/>
			}
			tooltip={tooltip}
		>
			<Chip.Icon>
				<DrawIcon />
			</Chip.Icon>
			<Chip.Label>{label}</Chip.Label>
		</WithTooltip>
	);
}

/** Quick-look dialog when clicking a sent page annotations chip in the transcript. */
function PageAnnotationsLook({ subject, ended }: LookProps<PageAnnotationsSubject>) {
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
			data-page-annotate-look=""
			onMouseDown={(event) => {
				event.stopPropagation();
				if (event.target === event.currentTarget) ended("closed");
			}}
			role="presentation"
		>
			<div aria-label={t("title")} className={styles.lookCard} role="dialog">
				<div className={styles.lookHeader}>
					<span className={styles.lookTitle}>
						<DrawIcon />
						{t("title")}
					</span>
					<IconButton aria-label={t("close")} hierarchy="tertiary" onClick={() => ended("closed")}>
						<CloseIcon />
					</IconButton>
				</div>
				<ul className={styles.lookList}>
					{subject.items.map((item) => (
						<li className={styles.lookItem} key={item.number}>
							<span className={styles.lookBadge} style={{ background: ANNOTATION_INK.stroke }}>
								{item.number}
							</span>
							<div className={styles.lookBody}>
								<p className={styles.lookNote}>{item.note || "(no comment)"}</p>
								{item.target ? <p className={styles.lookTarget}>{item.target}</p> : null}
							</div>
						</li>
					))}
				</ul>
			</div>
		</div>,
		document.body,
	);
}

/** Safe wrapper around Elanor's `Composer.useActions()` so Page Annotate works in both Elanor and Wordgard composers. */
function useOptionalElanorActions() {
	try {
		return Composer.useActions();
	} catch {
		return null;
	}
}

/** Composer control button (+ ⌘K command handler) that launches the live page annotation overlay. */
export function AnnotatePageButton({ where, insert }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const elanorActions = useOptionalElanorActions();
	const [open, setOpen] = useState(false);
	const enabled = where.session !== undefined;

	useCommand(AnnotatePageCommand, () => {
		if (enabled) setOpen(true);
	});

	if (!enabled) return null;

	return (
		<>
			<Tooltip.Root>
				<Tooltip.Trigger
					render={
						<IconButton
							aria-label={t("annotatePage")}
							data-page-annotate-open=""
							hierarchy="tertiary"
							onClick={() => setOpen(true)}
						>
							<DrawIcon />
						</IconButton>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>{t("annotatePage")}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			{open
				? createPortal(
						<AnnotationOverlay
							onClose={() => setOpen(false)}
							onComplete={async (file, items) => {
								const rich = getRichComposer(where);
								if (rich !== undefined) {
									// Unified single chip: upload screenshot without emitting a second file chip,
									// bundle `{ machine, path }` right into PageAnnotationsSubject, and bind the local preview URL.
									const uploaded = file !== null ? await rich.uploadFile(file) : undefined;
									if (items.length > 0 || uploaded !== undefined) {
										const chipId = crypto.randomUUID();
										if (file !== null) {
											try {
												rich.registerPreviewUrl(chipId, URL.createObjectURL(file));
											} catch {
												// Ignore preview URL errors.
											}
										}
										const subject: JsonValue =
											uploaded !== undefined
												? {
														items: [...items],
														summary: "",
														screenshot: { machine: uploaded.machine, path: uploaded.path },
													}
												: { items: [...items], summary: "" };
										const chip: MentionChip = {
											kind: "mention",
											id: chipId,
											type: PageAnnotationsMention.name,
											subject,
											label: formatPageAnnotationsLabel(items),
										};
										insert([chip]);
									}
									setOpen(false);
									return;
								}
								if (file !== null) {
									elanorActions?.attach([file]);
								}
								if (items.length > 0) {
									const chip: MentionChip = {
										kind: "mention",
										id: crypto.randomUUID(),
										type: PageAnnotationsMention.name,
										subject: { items: [...items], summary: "" },
										label: formatPageAnnotationsLabel(items),
									};
									insert([chip]);
								}
								setOpen(false);
							}}
						/>,
						document.body,
					)
				: null}
		</>
	);
}

/** Clamps a floating note card near `point` so it stays inside the viewport. */
function noteCardPosition(point: Point): { readonly top: number; readonly left: number } {
	const vw = typeof window === "undefined" ? 1024 : window.innerWidth;
	const vh = typeof window === "undefined" ? 768 : window.innerHeight;
	const cardW = Math.min(320, vw - 24);
	const cardH = 156;
	const left = Math.max(12, Math.min(vw - cardW - 12, point.x + 16));
	const top = Math.max(72, Math.min(vh - cardH - 12, point.y - 12));
	return { top, left };
}

/** Renumbers annotations sequentially from 1. */
function renumber(list: readonly DrawnAnnotation[]): DrawnAnnotation[] {
	return list.map((item, idx) => ({ ...item, number: idx + 1 }));
}

type CropDrag =
	| { readonly kind: "draw"; readonly start: Point; readonly end: Point }
	| { readonly kind: "move"; readonly origin: Point; readonly initial: Rect; readonly current: Rect }
	| { readonly kind: "resize"; readonly anchor: Point; readonly current: Rect };

/** Clamps a moved crop rect so it stays inside the viewport. */
function moveCropRect(initial: Rect, dx: number, dy: number): Rect {
	const vw = typeof window === "undefined" ? 1024 : window.innerWidth;
	const vh = typeof window === "undefined" ? 768 : window.innerHeight;
	const x = Math.max(0, Math.min(vw - initial.width, initial.x + dx));
	const y = Math.max(0, Math.min(vh - initial.height, initial.y + dy));
	return { x, y, width: initial.width, height: initial.height };
}

/** Hit-tests whether `pt` lies on one of `rect`'s 4 corners, inside `rect`, or outside. */
function hitTestCrop(rect: Rect, pt: Point): { readonly kind: "corner"; readonly anchor: Point } | { readonly kind: "inside" } | null {
	const pad = 12;
	const left = rect.x;
	const right = rect.x + rect.width;
	const top = rect.y;
	const bottom = rect.y + rect.height;
	if (Math.abs(pt.x - left) <= pad && Math.abs(pt.y - top) <= pad) return { kind: "corner", anchor: { x: right, y: bottom } };
	if (Math.abs(pt.x - right) <= pad && Math.abs(pt.y - top) <= pad) return { kind: "corner", anchor: { x: left, y: bottom } };
	if (Math.abs(pt.x - left) <= pad && Math.abs(pt.y - bottom) <= pad) return { kind: "corner", anchor: { x: right, y: top } };
	if (Math.abs(pt.x - right) <= pad && Math.abs(pt.y - bottom) <= pad) return { kind: "corner", anchor: { x: left, y: top } };
	if (pt.x >= left && pt.x <= right && pt.y >= top && pt.y <= bottom) return { kind: "inside" };
	return null;
}

/** Full-viewport interactive annotation overlay. */
function AnnotationOverlay({
	onClose,
	onComplete,
}: {
	readonly onClose: () => void;
	readonly onComplete: (file: File | null, items: readonly PageAnnotationItem[]) => void | Promise<void>;
}) {
	const { t } = useMessages(messages);
	const [tool, setTool] = useState<ToolKind>("box");
	/** Committed annotations (confirmed with Done / Enter). */
	const [annotations, setAnnotations] = useState<readonly DrawnAnnotation[]>([]);
	/** Shape currently being dragged on screen (before pointerup). */
	const [draft, setDraft] = useState<DrawnAnnotation | null>(null);
	/** Newly placed annotation awaiting confirmation (Done / Enter) before being stored. */
	const [pending, setPending] = useState<DrawnAnnotation | null>(null);
	/** Existing committed annotation currently open for editing. */
	const [editingId, setEditingId] = useState<string | null>(null);
	const [crop, setCrop] = useState<Rect | null>(null);
	const [cropDrag, setCropDrag] = useState<CropDrag | null>(null);
	const [capturing, setCapturing] = useState(false);

	const noteInputRef = useRef<HTMLTextAreaElement>(null);
	const annotationsRef = useRef(annotations);
	annotationsRef.current = annotations;

	const activeCardItem =
		pending ?? (editingId === null ? undefined : annotations.find((a) => a.id === editingId));
	const activeCardId = activeCardItem?.id ?? null;
	const isPending = pending !== null;

	// Focus the comment textarea immediately whenever a pin/box is placed or an existing badge is clicked.
	useEffect(() => {
		if (activeCardId === null) return;
		const frame = window.requestAnimationFrame(() => {
			const input = noteInputRef.current;
			if (input === null) return;
			input.focus();
			const end = input.value.length;
			input.setSelectionRange(end, end);
		});
		return () => window.cancelAnimationFrame(frame);
	}, [activeCardId]);

	const commitPending = useCallback(() => {
		setPending((current) => {
			if (current === null) return null;
			setAnnotations((prev) => renumber([...prev, current]));
			return null;
		});
	}, []);

	useEffect(() => {
		const onKeyDown = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				if (pending !== null) {
					setPending(null);
				} else if (editingId !== null) {
					setEditingId(null);
				} else {
					onClose();
				}
				return;
			}
			const active = document.activeElement;
			const typing = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement;
			if (!typing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
				event.preventDefault();
				setAnnotations((prev) => renumber(prev.slice(0, -1)));
				setEditingId(null);
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [pending, editingId, onClose]);

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		const target = event.target as Element;
		if (target.closest("[data-page-annotate-control]") !== null) return;

		// Prevent the overlay click from stealing focus away from our note textarea.
		event.preventDefault();

		// If a note card is open, never accidentally spawn a new pin/box on an outside click.
		if (pending !== null) {
			if (pending.note.trim() === "") {
				setPending(null);
			}
			return;
		}
		if (editingId !== null) {
			setEditingId(null);
			return;
		}

		const pt: Point = { x: event.clientX, y: event.clientY };
		event.currentTarget.setPointerCapture(event.pointerId);

		if (tool === "crop") {
			if (crop !== null) {
				const hit = hitTestCrop(crop, pt);
				if (hit?.kind === "corner") {
					setCropDrag({ kind: "resize", anchor: hit.anchor, current: crop });
					return;
				}
				if (hit?.kind === "inside") {
					setCropDrag({ kind: "move", origin: pt, initial: crop, current: crop });
					return;
				}
			}
			setCropDrag({ kind: "draw", start: pt, end: pt });
			return;
		}

		const domHint = describeElementAt(document, pt.x, pt.y);
		if (tool === "pin") {
			const id = crypto.randomUUID();
			const nextNumber = annotationsRef.current.length + 1;
			setPending({
				id,
				number: nextNumber,
				kind: "pin",
				note: "",
				target: domHint,
				start: pt,
				end: pt,
				points: [pt],
			});
			return;
		}

		const id = crypto.randomUUID();
		setDraft({
			id,
			number: annotationsRef.current.length + 1,
			kind: tool,
			note: "",
			target: domHint,
			start: pt,
			end: pt,
			points: [pt],
		});
	};

	const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const pt: Point = { x: event.clientX, y: event.clientY };
		if (cropDrag !== null) {
			if (cropDrag.kind === "draw") {
				setCropDrag({ ...cropDrag, end: pt });
			} else if (cropDrag.kind === "move") {
				setCropDrag({
					...cropDrag,
					current: moveCropRect(cropDrag.initial, pt.x - cropDrag.origin.x, pt.y - cropDrag.origin.y),
				});
			} else {
				setCropDrag({ ...cropDrag, current: rectFromPoints(cropDrag.anchor, pt) });
			}
			return;
		}
		if (draft === null) return;
		if (draft.kind === "draw") {
			setDraft({ ...draft, end: pt, points: [...draft.points, pt] });
		} else {
			setDraft({ ...draft, end: pt });
		}
	};

	const onPointerUp = () => {
		if (cropDrag !== null) {
			const rect = cropDrag.kind === "draw" ? rectFromPoints(cropDrag.start, cropDrag.end) : cropDrag.current;
			setCrop(rect.width >= 20 && rect.height >= 20 ? rect : null);
			setCropDrag(null);
			return;
		}
		if (draft === null) return;
		const dx = Math.abs(draft.end.x - draft.start.x);
		const dy = Math.abs(draft.end.y - draft.start.y);
		const tiny = dx < 8 && dy < 8 && draft.points.length < 4;
		if (!tiny) {
			const midX = (draft.start.x + draft.end.x) / 2;
			const midY = (draft.start.y + draft.end.y) / 2;
			const target = draft.target || describeElementAt(document, midX, midY);
			setPending({ ...draft, target });
		}
		setDraft(null);
	};

	const updateActiveNote = useCallback(
		(value: string) => {
			if (pending !== null) {
				setPending((prev) => (prev === null ? null : { ...prev, note: value }));
				return;
			}
			if (editingId !== null) {
				setAnnotations((prev) => prev.map((item) => (item.id === editingId ? { ...item, note: value } : item)));
			}
		},
		[pending, editingId],
	);

	const deleteActiveItem = useCallback(() => {
		if (pending !== null) {
			setPending(null);
			return;
		}
		if (editingId !== null) {
			const targetId = editingId;
			setAnnotations((prev) => renumber(prev.filter((item) => item.id !== targetId)));
			setEditingId(null);
		}
	}, [pending, editingId]);

	const finishActiveItem = useCallback(() => {
		if (pending !== null) {
			commitPending();
		} else {
			setEditingId(null);
		}
	}, [pending, commitPending]);

	const handleSubmit = async () => {
		if (capturing) return;
		setCapturing(true);
		const finalList =
			pending !== null && pending.note.trim() !== ""
				? renumber([...annotations, pending])
				: annotations;
		setPending(null);
		setEditingId(null);
		const items: PageAnnotationItem[] = finalList.map((a) => ({
			number: a.number,
			kind: a.kind,
			note: a.note.trim(),
			target: a.target,
		}));
		try {
			const file = await captureAnnotatedScreenshot(document, finalList, crop);
			await onComplete(file, items);
		} catch {
			await onComplete(null, items);
		} finally {
			setCapturing(false);
		}
	};

	const allDrawn: DrawnAnnotation[] = [
		...annotations,
		...(pending !== null ? [pending] : []),
		...(draft !== null ? [draft] : []),
	];
	const activeCrop =
		cropDrag === null
			? crop
			: cropDrag.kind === "draw"
				? rectFromPoints(cropDrag.start, cropDrag.end)
				: cropDrag.current;
	const totalReadyCount = annotations.length + (pending !== null && pending.note.trim() !== "" ? 1 : 0);

	const onNoteKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		event.stopPropagation();
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			finishActiveItem();
		}
	};

	return (
		<div
			className={styles.overlay}
			data-page-annotate-overlay=""
			data-page-annotate-ui=""
			onKeyDown={(event) => event.stopPropagation()}
			onMouseDown={(event) => event.stopPropagation()}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={onPointerUp}
		>
			{/* SVG live drawing layer */}
			<svg aria-hidden="true" className={styles.svgLayer}>
				<defs>
					<marker
						id="pa-arrow"
						markerHeight="8"
						markerWidth="8"
						orient="auto-start-reverse"
						refX="7"
						refY="4"
					>
						<path d="M 0 0 L 8 4 L 0 8 z" fill={ANNOTATION_INK.stroke} />
					</marker>
				</defs>

				{/* Dimmed area outside optional crop box + move/resize handles while Crop tool is active */}
				{activeCrop !== null ? (
					<g>
						<path
							d={`M 0 0 H ${window.innerWidth} V ${window.innerHeight} H 0 Z M ${activeCrop.x} ${activeCrop.y} V ${activeCrop.y + activeCrop.height} H ${activeCrop.x + activeCrop.width} V ${activeCrop.y} Z`}
							fill="rgba(0, 0, 0, 0.32)"
							fillRule="evenodd"
						/>
						<rect
							fill="transparent"
							height={activeCrop.height}
							rx={6}
							stroke="#ffffff"
							strokeDasharray="6 4"
							strokeWidth={2}
							style={tool === "crop" ? { pointerEvents: "auto", cursor: "move" } : undefined}
							width={activeCrop.width}
							x={activeCrop.x}
							y={activeCrop.y}
						/>
						{tool === "crop"
							? (
									[
										[activeCrop.x, activeCrop.y, "nwse-resize"],
										[activeCrop.x + activeCrop.width, activeCrop.y, "nesw-resize"],
										[activeCrop.x, activeCrop.y + activeCrop.height, "nesw-resize"],
										[activeCrop.x + activeCrop.width, activeCrop.y + activeCrop.height, "nwse-resize"],
									] as const
								).map(([cx, cy, cursor], idx) => (
									<circle
										cx={cx}
										cy={cy}
										fill="#ffffff"
										key={idx}
										r={6}
										stroke="#111827"
										strokeWidth={1.75}
										style={{ pointerEvents: "auto", cursor }}
									/>
								))
							: null}
					</g>
				) : null}

				{/* Shapes & numbered badges */}
				{allDrawn.map((item) => {
					const badge = badgePointOf(item);
					const cleanNote = item.note.replace(/\s+/g, " ").trim();
					const shortNote = cleanNote.length > 36 ? `${cleanNote.slice(0, 35)}…` : cleanNote;
					const uncommitted = pending?.id === item.id;
					return (
						<g key={item.id} opacity={uncommitted ? 0.85 : 1}>
							{item.kind === "box" ? (
								(() => {
									const r = rectFromPoints(item.start, item.end);
									return (
										<rect
											fill={ANNOTATION_INK.fill}
											height={r.height}
											rx={6}
											stroke={ANNOTATION_INK.stroke}
											strokeDasharray={uncommitted ? "5 3" : undefined}
											strokeWidth={2.5}
											width={r.width}
											x={r.x}
											y={r.y}
										/>
									);
								})()
							) : null}
							{item.kind === "arrow" ? (
								<line
									markerEnd="url(#pa-arrow)"
									stroke={ANNOTATION_INK.stroke}
									strokeLinecap="round"
									strokeWidth={3}
									x1={item.start.x}
									x2={item.end.x}
									y1={item.start.y}
									y2={item.end.y}
								/>
							) : null}
							{item.kind === "draw" && item.points.length > 1 ? (
								<polyline
									fill="none"
									points={item.points.map((p) => `${p.x},${p.y}`).join(" ")}
									stroke={ANNOTATION_INK.stroke}
									strokeLinecap="round"
									strokeLinejoin="round"
									strokeWidth={3.5}
								/>
							) : null}

							{/* Clickable numbered badge */}
							<g
								className={styles.badgeHit}
								data-page-annotate-control=""
								onClick={(event) => {
									event.stopPropagation();
									if (!uncommitted) {
										setPending(null);
										setEditingId(item.id);
									}
								}}
								onPointerDown={(event) => {
									event.preventDefault();
									event.stopPropagation();
								}}
							>
								<circle cx={badge.x} cy={badge.y} fill={ANNOTATION_INK.stroke} r={12} stroke="#ffffff" strokeWidth={2} />
								<text
									dominantBaseline="central"
									fill="#ffffff"
									fontSize={12}
									fontWeight={700}
									textAnchor="middle"
									x={badge.x}
									y={badge.y}
								>
									{item.number}
								</text>
								{shortNote !== "" ? (
									<g transform={`translate(${badge.x + 18}, ${badge.y - 12})`}>
										<rect
											fill="rgba(17, 24, 39, 0.88)"
											height={24}
											rx={6}
											stroke={ANNOTATION_INK.stroke}
											strokeWidth={1.5}
											width={Math.max(48, shortNote.length * 7 + 16)}
										/>
										<text
											dominantBaseline="central"
											fill="#ffffff"
											fontSize={12}
											fontWeight={600}
											x={8}
											y={12}
										>
											{shortNote}
										</text>
									</g>
								) : null}
							</g>
						</g>
					);
				})}
			</svg>

			{/* Floating top-center toolbar */}
			<div className={styles.toolbar} data-page-annotate-control="" data-page-annotate-toolbar="">
				<div className={styles.group}>
					{(
						[
							["box", t("toolBox")],
							["arrow", t("toolArrow")],
							["pin", t("toolPin")],
							["draw", t("toolDraw")],
							["crop", t("toolCrop")],
						] as const
					).map(([kind, label]) => (
						<button
							className={styles.toolBtn}
							data-active={tool === kind ? "true" : undefined}
							key={kind}
							onClick={() => setTool(kind)}
							type="button"
						>
							{label}
						</button>
					))}
				</div>

				<div className={styles.divider} />

				<div className={styles.group}>
					<IconButton
						aria-label={t("undo")}
						disabled={annotations.length === 0 && pending === null}
						hierarchy="tertiary"
						onClick={() => {
							if (pending !== null) {
								setPending(null);
							} else {
								setAnnotations((prev) => renumber(prev.slice(0, -1)));
								setEditingId(null);
							}
						}}
					>
						<UndoIcon />
					</IconButton>
					<IconButton
						aria-label={t("clear")}
						disabled={annotations.length === 0 && pending === null && crop === null}
						hierarchy="tertiary"
						onClick={() => {
							setAnnotations([]);
							setPending(null);
							setCrop(null);
							setEditingId(null);
						}}
					>
						<DeleteIcon />
					</IconButton>
					<Button density="compact" hierarchy="tertiary" onClick={onClose}>
						{t("cancel")}
					</Button>
					<Button
						data-page-annotate-submit=""
						density="compact"
						disabled={capturing}
						onClick={() => void handleSubmit()}
					>
						{capturing
							? t("capturing")
							: totalReadyCount > 0
								? `${t("addToChat")} (${totalReadyCount})`
								: t("addToChat")}
					</Button>
				</div>
			</div>

			{/* Inline note editor for the pending or selected annotation */}
			{activeCardItem !== undefined ? (
				<div
					className={styles.noteCard}
					data-page-annotate-control=""
					data-page-annotate-note-editor=""
					key={activeCardItem.id}
					style={noteCardPosition(badgePointOf(activeCardItem))}
				>
					<TextArea
						aria-label={t("notePlaceholder")}
						autoFocus
						data-page-annotate-note-input=""
						maxLength={2_000}
						onKeyDown={onNoteKeyDown}
						onValueChange={updateActiveNote}
						placeholder={t("notePlaceholder")}
						ref={noteInputRef}
						value={activeCardItem.note}
					/>
					<div className={styles.noteActions}>
						<span className={styles.noteTarget}>{activeCardItem.target}</span>
						<div className={styles.group}>
							<IconButton
								aria-label={isPending ? t("cancel") : t("delete")}
								hierarchy="tertiary"
								onClick={deleteActiveItem}
							>
								<DeleteIcon />
							</IconButton>
							<Button density="compact" onClick={finishActiveItem}>
								{t("save")}
							</Button>
						</div>
					</div>
				</div>
			) : null}

			{/* Bottom hint pill */}
			<div className={styles.hintBar}>{t("hint")}</div>
		</div>
	);
}
