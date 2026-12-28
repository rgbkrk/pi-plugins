// The Ghost Author plugin's web facet:
// Connects to `rgbkrk.composer`'s Wordgard bridge via its `globalThis` symbol registry (zero hard coupling!),
// watches typing pauses & newly arrived assistant messages, and renders personalized faint inline ghost text
// at the caret (`Tab` to accept, keep typing to dismiss).

import { Button } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import {
	AutoAwesomeIcon,
	type Command,
	command,
	plugin as webPlugin,
	useAction,
	useCommand,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	PreferenceChoice,
	type PreferenceControlProps,
	preferenceView,
	usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type ComposerButtonProps,
	composerPart,
	SessionParts,
	sidePart,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	getRichComposer,
	type RichComposerEvent,
	type RichComposerHandle,
} from "../composer/bridge.ts";
import {
	compactText,
	formatCompactedSteps,
	GHOST_PRESETS,
	GhostAuthorModel,
	GhostAuthorService,
	type GhostOutcome,
	type GhostTraceEntry,
} from "./contract.ts";
import styles from "./inspector.module.css";
import { messages } from "./messages.ts";
import { ghostAuthorPlugin } from "./plugin.ts";

const NO_READ = [] as const;
const EMPTY_PARAMS = {} as const;

type BridgeEvent = RichComposerEvent;
type BridgeHandle = RichComposerHandle;

function getBridgeHandle(where: MentionWhere): BridgeHandle | undefined {
	return getRichComposer(where);
}

/**
 * Inspects the transcript's latest activity and returns:
 * - `{ phase: "reply", key }` when a finished assistant answer is the newest item, OR
 * - `{ phase: "steering", key }` when the agent is mid-turn and has emitted new tool calls / steps after the user's message.
 * Returns `null` immediately after a user Send before any agent step has appeared (prevents rewording the just-sent prompt).
 */
function latestTranscriptSignal(anchor: Element | null): { readonly phase: "reply" | "steering"; readonly key: string } | null {
	const root = anchor?.closest("[data-attach-drop]");
	if (!root) return null;
	const nodes = Array.from(
		root.querySelectorAll(
			"[data-transcript-answer], [data-transcript-user], [data-transcript-nested], [data-transcript-script], [data-transcript-step]",
		),
	);
	if (nodes.length === 0) return null;
	const newest = nodes[nodes.length - 1]!;
	// Immediately after the user hits Send (no agent step/reply yet): don't predict a rewording of their prompt.
	if (newest.hasAttribute("data-transcript-user")) return null;
	const text = (newest.textContent ?? "").replace(/\s+/g, " ").trim();
	if (text === "") return null;
	if (newest.getAttribute("data-transcript-answer") === "final") {
		return { phase: "reply", key: `final:${text.slice(-360)}` };
	}
	return { phase: "steering", key: `step:${nodes.length}:${text.slice(-240)}` };
}

/**
 * Reads separated, smart-compacted context from the active transcript:
 * - `recentContext`: the last 5 User/Assistant messages (head+tail compacted, never crowded out by tool calls)
 * - `recentSteps`: the last 3 live agent tool steps since the newest user message (with an `… (N earlier tool steps omitted)` marker)
 */
function readSeparatedContext(anchor: Element | null): {
	readonly recentContext: string | undefined;
	readonly recentSteps: string | undefined;
} {
	const root = anchor?.closest("[data-attach-drop]");
	if (!root) return { recentContext: undefined, recentSteps: undefined };

	// Lane 1: Last 5 User / Assistant messages (head+tail compacted so opening topic and closing question stay intact).
	const msgNodes = Array.from(root.querySelectorAll("[data-transcript-user], [data-transcript-answer]"));
	const msgParts: string[] = [];
	const omittedMsgs = Math.max(0, msgNodes.length - 5);
	if (omittedMsgs > 0) {
		msgParts.push(`… (${omittedMsgs} earlier message${omittedMsgs === 1 ? "" : "s"} omitted)`);
	}
	for (const node of msgNodes.slice(-5)) {
		const role = node.hasAttribute("data-transcript-user") ? "User" : "Assistant";
		const compacted = compactText(node.textContent ?? "", 650);
		if (compacted !== "") msgParts.push(`${role}: ${compacted}`);
	}
	const recentContext = msgParts.join("\n").slice(-3_600) || undefined;

	// Lane 2: Live agent tool steps occurring AFTER the newest user message (last 3 + omitted count).
	const allNodes = Array.from(
		root.querySelectorAll(
			"[data-transcript-user], [data-transcript-nested], [data-transcript-script], [data-transcript-step]",
		),
	);
	let lastUserIdx = -1;
	for (let i = allNodes.length - 1; i >= 0; i -= 1) {
		if (allNodes[i]!.hasAttribute("data-transcript-user")) {
			lastUserIdx = i;
			break;
		}
	}
	const currentTurnSteps =
		lastUserIdx >= 0
			? allNodes
					.slice(lastUserIdx + 1)
					.map((n) => n.textContent ?? "")
			: [];
	const recentSteps = formatCompactedSteps(currentTurnSteps, 3, 260).slice(-1_400) || undefined;

	return { recentContext, recentSteps };
}

/** Looks up an exact or prefix-continuation hit in the current-turn suggestion cache for 0ms instant ghost text. */
function lookupCachedSuggestion(cache: ReadonlyMap<string, string>, prefix: string): string | undefined {
	const exact = cache.get(prefix);
	if (exact !== undefined) return exact;
	// If the user typed forward along a previously cached completion, slice the remaining tail immediately!
	for (const [oldPrefix, oldCompletion] of cache) {
		if (prefix.length > oldPrefix.length && prefix.startsWith(oldPrefix)) {
			const typed = prefix.slice(oldPrefix.length);
			if (oldCompletion.startsWith(typed) && oldCompletion.length > typed.length) {
				return oldCompletion.slice(typed.length);
			}
		}
	}
	return undefined;
}

const ghostWeb = webPlugin("rgbkrk.ghost-author");

/** Dockable session side pane showing live Ghost Author completion traces. */
export const GhostInspectorPane = ghostWeb.sidePart<undefined>("inspector");

const InspectCommand: Command = {
	id: ghostAuthorPlugin.id("inspect"),
	title: messages.message("inspectCommand"),
	icon: AutoAwesomeIcon,
};

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, InspectCommand);
	self.contribute(SessionParts, [
		sidePart({
			token: GhostInspectorPane,
			title: messages.message("inspectTitle"),
			icon: AutoAwesomeIcon,
			component: () => <GhostInspectorView />,
			opens: "menu",
			keepMounted: true,
		}),
	]);
	preferenceView(self, {
		preference: GhostAuthorModel,
		title: messages.message("prefModelTitle"),
		group: messages.message("prefGroup"),
		description: messages.message("prefModelHint"),
		component: GhostModelPicker,
	});
	composerPart(self, {
		slot: "footer",
		part: ghostAuthorPlugin.id("observer"),
		component: GhostAuthorObserver,
	});
});

function GhostModelPicker(named: PreferenceControlProps) {
	const [model, set] = usePreference(GhostAuthorModel);
	return (
		<PreferenceChoice
			data={{ "data-preference-choice": GhostAuthorModel.name }}
			onPick={set}
			options={GHOST_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
			value={model}
			{...named}
		/>
	);
}

/** Quiet, restrained status indicator: only accepted and late get a 5px dot; other states stay pure typography. */
function OutcomeLabel({ outcome }: { readonly outcome: GhostOutcome }) {
	if (outcome === "accepted") {
		return (
			<span className={styles.status}>
				<span className={`${styles.dot} ${styles.dotAccepted}`} />
				accepted
			</span>
		);
	}
	if (outcome === "late") {
		return (
			<span className={styles.status}>
				<span className={`${styles.dot} ${styles.dotLate}`} />
				late
			</span>
		);
	}
	return <span className={styles.statusQuiet}>{outcome}</span>;
}

/** Keeps the tail of long prefixes so the inspector stays scannable instead of repeating a whole paragraph. */
function prefixTail(prefix: string, max = 140): string {
	if (prefix.length <= max) return prefix;
	return `…${prefix.slice(prefix.length - max).trimStart()}`;
}

/** Calm, NYTimes-inspired editorial side pane: hairline rules, clear text hierarchy, restrained color. */
function GhostInspectorView() {
	const { t } = useMessages(messages);
	const service = useHeld(GhostAuthorService, EMPTY_PARAMS, NO_READ);
	const action = useAction(service.kind === "ready" ? service.held : undefined);
	const [traces, setTraces] = useState<readonly GhostTraceEntry[]>([]);

	const latest = useRef({ service, action });
	latest.current = { service, action };

	const loadTraces = useCallback(async () => {
		const { service: curSvc, action: curAct } = latest.current;
		if (curSvc.kind !== "ready") return;
		const res = await curAct.overlap((ctx) => curSvc.held.plain.recentTraces({}, ctx));
		if (res.kind === "done") setTraces(res.value.traces);
	}, []);

	const paneRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (service.kind !== "ready") return;
		void loadTraces();
		const timer = window.setInterval(() => {
			// Gate polling when the tab is hidden or the keepMounted side pane is not visibly rendered.
			if (document.visibilityState !== "visible") return;
			if (paneRef.current && paneRef.current.offsetParent === null) return;
			void loadTraces();
		}, 1_200);
		return () => window.clearInterval(timer);
	}, [service.kind, loadTraces]);

	const acceptedCount = traces.filter((tr) => tr.outcome === "accepted").length;
	const shownOrActed = traces.filter(
		(tr) => tr.outcome === "accepted" || tr.outcome === "dismissed" || tr.outcome === "shown",
	).length;
	const lateCount = traces.filter((tr) => tr.outcome === "late").length;
	const latencies = traces.map((tr) => tr.latencyMs).sort((a, b) => a - b);
	const medianMs = latencies.length === 0 ? 0 : latencies[Math.floor(latencies.length / 2)]!;
	const acceptPct = shownOrActed === 0 ? 0 : Math.round((acceptedCount / shownOrActed) * 100);

	return (
		<div className={styles.pane} data-ghost-inspector-pane="" ref={paneRef}>
			<div className={styles.header}>
				<span className={styles.title}>{t("inspectTitle")}</span>
				<Button density="compact" hierarchy="tertiary" onClick={() => void loadTraces()}>
					{t("refresh")}
				</Button>
			</div>

			{traces.length > 0 ? (
				<div className={styles.summaryStrip}>
					<span className={styles.summaryMetric}>
						<span className={styles.summaryValue}>
							{acceptedCount}/{shownOrActed}
						</span>
						accepted ({acceptPct}%)
					</span>
					<span className={styles.summaryMetric}>
						<span className={styles.summaryValue}>{lateCount}</span>
						late
					</span>
					<span className={styles.summaryMetric}>
						<span className={styles.summaryValue}>{medianMs}ms</span>
						median
					</span>
					<span className={styles.summaryMetric}>
						<span className={styles.summaryValue}>{traces.length}</span>
						runs
					</span>
				</div>
			) : null}

			{traces.length === 0 ? (
				<p className={styles.empty}>{t("inspectEmpty")}</p>
			) : (
				<div className={styles.list}>
					{traces.map((entry) => {
						const compClass =
							entry.outcome === "accepted"
								? styles.completionAccepted
								: entry.outcome === "late"
									? styles.completionLate
									: styles.completion;
						return (
							<div className={styles.row} data-outcome={entry.outcome} key={entry.id}>
								<div className={styles.metaRow}>
									<OutcomeLabel outcome={entry.outcome} />
									<span>{entry.phase}</span>
									<span>{entry.latencyMs}ms</span>
									{entry.confidence !== undefined ? <span>{entry.confidence.toFixed(2)}</span> : null}
									<span>{entry.model.split("/").pop()}</span>
									<span className={styles.time}>{entry.ts.slice(11, 19)}</span>
								</div>

								<div className={styles.body}>
									{entry.prefix ? <span className={styles.prefix}>{prefixTail(entry.prefix)}</span> : null}
									{entry.completion ? (
										<span className={compClass}>{entry.completion}</span>
									) : (
										<span className={styles.completionMuted}>
											(suppressed{entry.error ? `: ${entry.error}` : ""})
										</span>
									)}
								</div>

								<details className={styles.details}>
									<summary>
										Inspect prompt ({entry.examplesCount} examples, {entry.composedPrompt.length} chars)
									</summary>
									<div className={styles.promptBody}>
										<div>
											<div className={styles.sectionLabel}>Composed input</div>
											<pre className={styles.pre}>{entry.composedPrompt}</pre>
										</div>
										{entry.raw ? (
											<div>
												<div className={styles.sectionLabel}>Raw model output</div>
												<pre className={styles.pre}>{entry.raw}</pre>
											</div>
										) : null}
									</div>
								</details>
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}

/** Invisible composer observer driving empty-composer next-move predictions, mid-run steering, and inline continuations. */
function GhostAuthorObserver({ where }: ComposerButtonProps) {
	const side = useSessionSide();
	const anchorRef = useRef<HTMLSpanElement>(null);
	const service = useHeld(GhostAuthorService, EMPTY_PARAMS, NO_READ);
	const action = useAction(service.kind === "ready" ? service.held : undefined);
	const [model] = usePreference(GhostAuthorModel);

	const latestRef = useRef({ service, action, model, where });
	latestRef.current = { service, action, model, where };

	useCommand(InspectCommand, () => {
		side?.open(GhostInspectorPane);
	});

	useEffect(() => {
		if (where.session === undefined) return;
		let unsub: (() => void) | undefined;
		let debounceTimer: number | null = null;
		let reqSeq = 0;
		let lastPredictedAnswer = "";
		let activeTraceId: string | null = null;
		// Per-turn suggestion cache: instant 0ms response if the user backspaces or types along a cached completion.
		const suggestionCache = new Map<string, string>();

		const reportOutcome = (traceId: string | null, outcome: GhostOutcome) => {
			if (!traceId) return;
			const { service: curSvc, action: curAct } = latestRef.current;
			if (curSvc.kind !== "ready") return;
			void curAct.overlap((ctx) => curSvc.held.plain.outcome({ traceId, outcome }, ctx));
		};

		const requestCompletion = (prefix: string, suffix = "", phase: "reply" | "steering" = "reply") => {
			const { service: curSvc, action: curAct, model: curModel, where: curWhere } = latestRef.current;
			if (curSvc.kind !== "ready" || curModel === "off") return;
			if (/(?:^|\s)[@/][^\s]*$/.test(prefix)) return;

			const cacheKey = suffix ? `${prefix}\u0000${suffix}` : prefix;
			const cached = suffix ? suggestionCache.get(cacheKey) : lookupCachedSuggestion(suggestionCache, prefix);
			if (cached !== undefined && cached !== "") {
				const handle = getBridgeHandle(curWhere);
				const st = handle?.getTextState();
				const curPrefix = st?.prefix ?? st?.text ?? "";
				const curSuffix = st?.suffix ?? "";
				if (handle && curPrefix === prefix && curSuffix === suffix) {
					handle.setGhostText(cached);
					return;
				}
			}

			const seq = ++reqSeq;
			const { recentContext, recentSteps } = readSeparatedContext(anchorRef.current);
			if (prefix.trim() === "" && suffix.trim() === "" && !recentContext && !recentSteps) return;

			void curAct
				.overlap((ctx) =>
					curSvc.held.plain.complete(
						{ prefix, suffix: suffix || undefined, recentContext, recentSteps, phase, model: curModel },
						ctx,
					),
				)
				.then((res) => {
					if (res.kind !== "done") return;
					const { traceId, completion } = res.value;
					if (!completion) return;
					if (suggestionCache.size >= 40) {
						const firstKey = suggestionCache.keys().next().value;
						if (firstKey !== undefined) suggestionCache.delete(firstKey);
					}
					suggestionCache.set(cacheKey, completion);

					const handle = getBridgeHandle(curWhere);
					if (!handle) {
						reportOutcome(traceId, "late");
						return;
					}
					const now = handle.getTextState();
					const curPrefix = now.prefix ?? now.text;
					const curSuffix = now.suffix ?? "";
					if (seq !== reqSeq || curSuffix !== suffix) {
						reportOutcome(traceId, "late");
						return;
					}
					const toShow =
						curPrefix === prefix
							? completion
							: suffix
								? undefined
								: lookupCachedSuggestion(suggestionCache, curPrefix);
					if (!toShow) {
						reportOutcome(traceId, "late");
						return;
					}
					if (activeTraceId !== null && activeTraceId !== traceId) {
						reportOutcome(activeTraceId, "dismissed");
					}
					activeTraceId = traceId;
					handle.setGhostText(toShow);
				});
		};

		const schedule = (prefix: string, delayMs: number, phase: "reply" | "steering" = "reply", suffix = "") => {
			if (debounceTimer !== null) window.clearTimeout(debounceTimer);
			debounceTimer = window.setTimeout(() => {
				debounceTimer = null;
				requestCompletion(prefix, suffix, phase);
			}, delayMs);
		};

		const attachBridge = () => {
			const handle = getBridgeHandle(where);
			if (!handle) return false;
			unsub = handle.subscribe((event) => {
				const { service: curSvc, action: curAct } = latestRef.current;
				if (event.kind === "send") {
					if (debounceTimer !== null) window.clearTimeout(debounceTimer);
					reqSeq += 1;
					if (activeTraceId !== null) {
						reportOutcome(activeTraceId, "dismissed");
						activeTraceId = null;
					}
					suggestionCache.clear();
					if (curSvc.kind === "ready") {
						void curAct.overlap((ctx) => curSvc.held.plain.record({ text: event.text, accepted: false }, ctx));
					}
					return;
				}
				if (event.kind === "ghost-accept") {
					if (activeTraceId !== null) {
						reportOutcome(activeTraceId, "accepted");
						activeTraceId = null;
					}
					if (curSvc.kind === "ready") {
						void curAct.overlap((ctx) => curSvc.held.plain.record({ text: event.text, accepted: true }, ctx));
					}
					return;
				}
				if (event.kind === "change") {
					if (event.empty) {
						if (debounceTimer !== null) window.clearTimeout(debounceTimer);
						reqSeq += 1;
						if (activeTraceId !== null) {
							reportOutcome(activeTraceId, "dismissed");
							activeTraceId = null;
						}
						const cachedEmpty = suggestionCache.get("");
						if (cachedEmpty) {
							getBridgeHandle(latestRef.current.where)?.setGhostText(cachedEmpty);
						}
						return;
					}
					const curPrefix = event.prefix ?? event.text;
					const curSuffix = event.suffix ?? "";
					const instant = curSuffix
						? suggestionCache.get(`${curPrefix}\u0000${curSuffix}`)
						: lookupCachedSuggestion(suggestionCache, curPrefix);
					if (instant) {
						if (debounceTimer !== null) window.clearTimeout(debounceTimer);
						getBridgeHandle(latestRef.current.where)?.setGhostText(instant);
						return;
					}
					// User typed something different from the shown ghost text: mark it dismissed.
					if (activeTraceId !== null) {
						reportOutcome(activeTraceId, "dismissed");
						activeTraceId = null;
					}
					if (curPrefix.trim().length >= 3) {
						schedule(curPrefix, 550, "reply", curSuffix);
					}
				}
			});
			return true;
		};

		// Retry briefly if Wordgard mounts in the same commit.
		let pollTimer: number | null = null;
		if (!attachBridge()) {
			pollTimer = window.setInterval(() => {
				if (attachBridge() && pollTimer !== null) {
					window.clearInterval(pollTimer);
					pollTimer = null;
				}
			}, 150);
		}

		// Watch both finished assistant replies AND live mid-run tool steps:
		// - After a finished reply (`reply` phase): predict the next turn quickly (450ms).
		// - During an active run when new tool steps appear (`steering` phase): re-query (1400ms debounce) for a
		//   mid-run steering nudge (never rewording the user's just-sent message!).
		const container = anchorRef.current?.closest("[data-attach-drop]");
		const observer =
			container != null && typeof MutationObserver !== "undefined"
				? new MutationObserver(() => {
						const handle = getBridgeHandle(latestRef.current.where);
						if (!handle || !handle.isEmpty()) return;
						const signal = latestTranscriptSignal(anchorRef.current);
						if (!signal || signal.key === lastPredictedAnswer) return;
						lastPredictedAnswer = signal.key;
						suggestionCache.clear();
						schedule("", signal.phase === "steering" ? 1_400 : 450, signal.phase);
					})
				: null;
		if (observer && container) {
			observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-transcript-answer"] });
		}

		return () => {
			if (debounceTimer !== null) window.clearTimeout(debounceTimer);
			if (pollTimer !== null) window.clearInterval(pollTimer);
			observer?.disconnect();
			unsub?.();
		};
	}, [where]);

	return <span ref={anchorRef} style={{ display: "none" }} />;
}
