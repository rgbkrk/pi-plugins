// `@` mention and `/` slash command autocomplete popup for the Wordgard Rich Composer.
// Consumes Pi Roam's native `ComposerParts` (`slot: "suggestions"`) and `MentionTypes` registries so every built-in
// and third-party mention source (files, people, agents, sessions, workspaces, models, things) and slash source
// (`/compact`, skills, prompt templates) works identically inside Wordgard.

import type { JsonValue } from "@earendil-works/pi-roam/v1";
import type { MentionScope, MentionTypeName, MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { SessionMention } from "@earendil-works/pi-roam/v1/sessions";
import { ChevronRightIcon, useMessages, useMessageText, useRegistry } from "@earendil-works/pi-roam/v1/web";
import {
	type Found,
	groupRank,
	type MentionTypeEntry,
	MentionTypes,
	type SourceItem,
	type SourceProps,
} from "@earendil-works/pi-roam/v1/web/mentions";
import {
	type ComposerPart,
	ComposerParts,
	type TextItem,
	type TextSourceProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type ComponentType,
	memo,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import styles from "./composer.module.css";
import { messages } from "./messages.ts";
import type { ActiveTriggerMatch } from "./trigger-match.ts";

export type SuggestionPart = Extract<ComposerPart, { readonly slot: "suggestions" }>;

export type SuggestionKeyHandler = {
	readonly move: (delta: -1 | 1) => void;
	readonly pick: () => boolean;
	readonly tab: () => boolean;
	readonly close: () => void;
};

type MentionChoice = {
	readonly kind: "mention";
	readonly key: string;
	readonly type: MentionTypeName;
	readonly subject: JsonValue;
	readonly label: string;
	readonly hint?: string | undefined;
	readonly enter?: string | undefined;
	readonly icon: ComponentType;
	readonly score: number;
};

type TextChoice = {
	readonly kind: "text";
	readonly key: string;
	readonly label: string;
	readonly hint?: string | undefined;
	readonly insert: string;
	readonly score: number;
};

type AnyChoice = MentionChoice | TextChoice;

type GroupReport = {
	readonly id: string;
	readonly title: string;
	readonly order: number;
	readonly query: string;
	readonly items: readonly AnyChoice[];
	readonly done: boolean;
	readonly step?: boolean | undefined;
	readonly error?: string | undefined;
};

const MAX_PER_GROUP = 6;
const MAX_PER_STEP = 12;

/** Mounts a single `MentionType` source and forwards its reports for `query`. */
const MentionSourceMount = memo(function MentionSourceMount({
	entry,
	query,
	where,
	scope,
	onReport,
}: {
	readonly entry: MentionTypeEntry;
	readonly query: string;
	readonly where: MentionWhere;
	readonly scope: MentionScope;
	readonly onReport: (id: string, report: GroupReport | null) => void;
}) {
	const text = useMessageText();
	const title = text(entry.page.title);
	const Source = entry.page.source as ComponentType<SourceProps<JsonValue>> | undefined;
	const id = `mention:${entry.type.name}`;
	const order = groupRank(entry.group);
	const defaultIcon = entry.page.icon;

	const latest = useRef({ onReport, title, order, type: entry.type.name, defaultIcon, currentSession: where.session });
	latest.current = { onReport, title, order, type: entry.type.name, defaultIcon, currentSession: where.session };

	const report = useCallback(
		(found: Found<JsonValue>) => {
			const cur = latest.current;
			const items: MentionChoice[] = [];
			for (const item of found.items) {
				// Exclude the active session itself when searching sessions across all projects.
				if (
					cur.type === SessionMention.name &&
					cur.currentSession !== undefined &&
					(item.subject as { readonly session?: string } | null)?.session === cur.currentSession
				) {
					continue;
				}
				const enter = (item as { readonly enter?: string }).enter;
				items.push({
					kind: "mention",
					key: `${cur.type}:${item.key}`,
					type: cur.type,
					subject: item.subject,
					label: item.label,
					hint: item.hint,
					enter,
					icon: item.icon ?? cur.defaultIcon,
					score: item.score,
				});
			}
			cur.onReport(id, {
				id,
				title: cur.title,
				order: cur.order,
				query: found.query,
				items,
				done: found.done,
				step: found.step,
				error: found.error,
			});
		},
		[id],
	);

	useEffect(() => () => latest.current.onReport(id, null), [id]);

	if (Source === undefined) return null;
	// For `SessionMention`, pass `purpose="open"` so Pi Roam's native `SessionSource` searches across all projects
	// (`RolePlaces` under `PI_WORKSPACE`) instead of scoping `@` mentions to sibling sessions in the current folder.
	const purpose = entry.type.name === SessionMention.name ? "open" : "insert";
	return <Source base purpose={purpose} query={query} report={report} scope={scope} where={where} />;
});

/** Mounts a single `TextSource` (slash command, skill, prompt template) and forwards its reports. */
const TextSourceMount = memo(function TextSourceMount({
	part,
	title,
	Source,
	query,
	where,
	scope,
	order,
	onReport,
}: {
	readonly part: string;
	readonly title: string;
	readonly Source: ComponentType<TextSourceProps>;
	readonly query: string;
	readonly where: MentionWhere;
	readonly scope: MentionScope;
	readonly order: number;
	readonly onReport: (id: string, report: GroupReport | null) => void;
}) {
	const id = `text:${part}`;
	const latest = useRef({ onReport, title, order });
	latest.current = { onReport, title, order };

	const report = useCallback(
		(found: Pick<Found<JsonValue>, "query" | "done" | "error"> & { readonly items: readonly TextItem[] }) => {
			const cur = latest.current;
			const items: TextChoice[] = found.items.map((item) => ({
				kind: "text",
				key: `${id}:${item.key}`,
				label: item.label,
				hint: item.hint,
				insert: item.insert,
				score: item.score,
			}));
			cur.onReport(id, {
				id,
				title: cur.title,
				order: cur.order,
				query: found.query,
				items,
				done: found.done,
				error: found.error,
			});
		},
		[id],
	);

	useEffect(() => () => latest.current.onReport(id, null), [id]);

	return <Source query={query} report={report} scope={scope} where={where} />;
});

/** Extracts all registered `suggestions` entries from `ComposerParts`. */
export function useSuggestionEntries(): readonly SuggestionPart[] {
	const parts = useRegistry(ComposerParts);
	return useMemo(() => {
		const out: SuggestionPart[] = [];
		for (const { value } of parts?.values() ?? []) {
			if (value.slot === "suggestions") out.push(value);
		}
		return out;
	}, [parts]);
}

/** Floating autocomplete popup rendered above the Wordgard composer when a `@` or `/` trigger is active. */
export function WordgardSuggestions({
	where,
	match,
	entries,
	keyHandlerRef,
	onPickMention,
	onPickText,
	onDrillDown,
	onClose,
}: {
	readonly where: MentionWhere;
	readonly match: ActiveTriggerMatch;
	readonly entries: readonly SuggestionPart[];
	readonly keyHandlerRef: RefObject<SuggestionKeyHandler | null>;
	readonly onPickMention: (
		choice: { readonly type: MentionTypeName; readonly subject: JsonValue; readonly label: string },
		match: ActiveTriggerMatch,
	) => void;
	readonly onPickText: (insert: string, match: ActiveTriggerMatch) => void;
	readonly onDrillDown: (enter: string, match: ActiveTriggerMatch) => void;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const text = useMessageText();
	const mentionTypes = useRegistry(MentionTypes);

	const scope = useMemo<MentionScope>(() => ({ workspace: where.workspace }), [where.workspace]);

	// Entries matching the active trigger character (`@`, `/`, etc.).
	const matchingParts = useMemo(
		() => entries.filter((entry) => entry.trigger.character === match.character),
		[entries, match.character],
	);

	// Resolve which MentionType entries should mount for this trigger.
	const activeMentionTypes = useMemo(() => {
		const seen = new Set<string>();
		const out: MentionTypeEntry[] = [];
		for (const part of matchingParts) {
			if (part.completes.kind !== "mentions") continue;
			const allowed = part.completes.types;
			for (const { value } of mentionTypes?.values() ?? []) {
				if (value.page.source === undefined) continue;
				if (allowed !== "all" && !allowed.includes(value.type.name)) continue;
				if (seen.has(value.type.name)) continue;
				seen.add(value.type.name);
				out.push(value);
			}
		}
		return out;
	}, [matchingParts, mentionTypes]);

	const activeTextSources = useMemo(() => {
		const out: Array<{
			readonly part: string;
			readonly title: string;
			readonly source: ComponentType<TextSourceProps>;
		}> = [];
		for (const part of matchingParts) {
			if (part.completes.kind === "text") {
				out.push({ part: part.part, title: text(part.completes.title), source: part.completes.source });
			}
		}
		return out;
	}, [matchingParts, text]);

	const [reports, setReports] = useState<ReadonlyMap<string, GroupReport>>(() => new Map());
	const onReport = useCallback((id: string, next: GroupReport | null) => {
		setReports((prev) => {
			const copy = new Map(prev);
			if (next === null) copy.delete(id);
			else copy.set(id, next);
			return copy;
		});
	}, []);

	// Build sorted visible groups for the current query (keeping previous results briefly while sources search).
	const { groups, flat, searching, errorText } = useMemo(() => {
		const currentGroups: GroupReport[] = [];
		let anySearching = false;
		let firstError: string | undefined;

		for (const rep of reports.values()) {
			const isCurrent = rep.query === match.query;
			if (!isCurrent || !rep.done) anySearching = true;
			if (isCurrent && rep.error && !firstError) firstError = rep.error;
			if (rep.items.length > 0) {
				const cap = rep.step ? MAX_PER_STEP : MAX_PER_GROUP;
				currentGroups.push({
					...rep,
					items: rep.items.slice(0, cap),
				});
			}
		}

		currentGroups.sort((a, b) => {
			if (a.order !== b.order) return a.order - b.order;
			const topA = a.items[0]?.score ?? 0;
			const topB = b.items[0]?.score ?? 0;
			return topB - topA;
		});

		const flatItems: AnyChoice[] = [];
		for (const g of currentGroups) {
			for (const item of g.items) flatItems.push(item);
		}

		return {
			groups: currentGroups,
			flat: flatItems,
			searching: anySearching && reports.size === 0 ? true : anySearching,
			errorText: firstError,
		};
	}, [reports, match.query]);

	const [activeIndex, setActiveIndex] = useState(0);

	// Clamp or reset highlight when query or list length changes.
	useEffect(() => {
		setActiveIndex(0);
	}, [match.query, match.character]);

	const clampedIndex = flat.length === 0 ? 0 : Math.min(activeIndex, flat.length - 1);

	const chooseItem = useCallback(
		(item: AnyChoice) => {
			if (item.kind === "mention") {
				onPickMention({ type: item.type, subject: item.subject, label: item.label }, match);
			} else {
				onPickText(item.insert, match);
			}
		},
		[match, onPickMention, onPickText],
	);

	// Expose keyboard actions to Wordgard's KeyBindings synchronously on every render.
	useLayoutEffect(() => {
		keyHandlerRef.current = {
			move: (delta) => {
				if (flat.length === 0) return;
				setActiveIndex((cur) => (cur + delta + flat.length) % flat.length);
			},
			pick: () => {
				const item = flat[clampedIndex];
				if (item === undefined) return false;
				chooseItem(item);
				return true;
			},
			tab: () => {
				const item = flat[clampedIndex];
				if (item === undefined) return false;
				if (item.kind === "mention" && item.enter) {
					onDrillDown(item.enter, match);
					return true;
				}
				chooseItem(item);
				return true;
			},
			close: onClose,
		};
		return () => {
			keyHandlerRef.current = null;
		};
	}, [keyHandlerRef, flat, clampedIndex, chooseItem, onDrillDown, match, onClose]);

	// Scroll highlighted item into view.
	const listRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = listRef.current?.querySelector(`[data-wg-suggestion-index="${clampedIndex}"]`);
		if (el instanceof HTMLElement && typeof el.scrollIntoView === "function") {
			el.scrollIntoView({ block: "nearest" });
		}
	}, [clampedIndex]);

	// Hide empty list if the query contains spaces and nothing matched (matches Pi Roam's UX).
	const hideEmpty = flat.length === 0 && !searching && match.query.includes(" ");

	let runningIndex = 0;

	return (
		<>
			{/* Invisible live source mounts */}
			{activeMentionTypes.map((entry) => (
				<MentionSourceMount
					entry={entry}
					key={entry.type.name}
					onReport={onReport}
					query={match.query}
					scope={scope}
					where={where}
				/>
			))}
			{activeTextSources.map((entry, idx) => (
				<TextSourceMount
					key={entry.part}
					onReport={onReport}
					order={idx}
					part={entry.part}
					query={match.query}
					scope={scope}
					Source={entry.source}
					title={entry.title}
					where={where}
				/>
			))}

			{hideEmpty ? null : (
				<div
					className={styles.suggestionsPopup}
					data-wg-suggestions=""
					onMouseDown={(event) => event.preventDefault()}
					ref={listRef}
					role="listbox"
				>
					{flat.length === 0 ? (
						<div className={styles.suggestionsEmpty}>
							{searching ? t("searching") : (errorText ?? t("nothingFound"))}
						</div>
					) : (
						groups.map((group) => (
							<div className={styles.suggestionGroup} key={group.id} role="group">
								<div className={styles.suggestionHeading}>{group.title}</div>
								{group.items.map((item) => {
									const idx = runningIndex++;
									const highlighted = idx === clampedIndex;
									const Icon = item.kind === "mention" ? item.icon : null;
									return (
										<button
											aria-selected={highlighted}
											className={styles.suggestionRow}
											data-highlighted={highlighted ? "" : undefined}
											data-wg-suggestion-index={idx}
											key={item.key}
											onClick={() => chooseItem(item)}
											onMouseEnter={() => setActiveIndex(idx)}
											role="option"
											type="button"
										>
											{Icon !== null ? (
												<span className={styles.suggestionIcon}>
													<Icon />
												</span>
											) : null}
											<span className={styles.suggestionLabel}>{item.label}</span>
											{item.hint ? <span className={styles.suggestionHint}>{item.hint}</span> : null}
											{item.kind === "mention" && item.enter ? (
												<span
													className={styles.suggestionEnter}
													onClick={(event) => {
														event.stopPropagation();
														onDrillDown(item.enter!, match);
													}}
													title="Tab to enter folder"
												>
													<span className={styles.suggestionKey}>Tab</span>
													<ChevronRightIcon />
												</span>
											) : null}
										</button>
									);
								})}
							</div>
						))
					)}
				</div>
			)}
		</>
	);
}
