// Web facet for `rgbkrk.fork-edit`:
// 1. Right-click / `…` session menu item (`CodingRailActions`) + `⌘K` command -> opens dockable `ForkEditPane`.
// 2. Lists every user/assistant turn (with editable `Thinking` and `Message` blocks + optional `Fork through here`
//    rewind cutoff).
// 3. Clicking `Fork with edits` creates a new `SessionWorkspace` in the same project (inheriting model & folder),
//    clones + patches its `store.sqlite` before opening it, and navigates straight into the edited fork.

import { Button } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, type SessionId, sessionOf, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CallSplitIcon,
	type Command,
	command,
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
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type ComposerButtonProps,
	composerPart,
	SessionParts,
	type SidePartProps,
	sidePart,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type EditableEntry, type EntryPatch, ForkEditService } from "./contract.ts";
import styles from "./fork-edit.module.css";
import { messages } from "./messages.ts";
import { forkEditPlugin } from "./plugin.ts";

const NO_READ = [] as const;
const EMPTY_PARAMS = {} as const;
const AGENT_READ = ["model", "location", "settings", "main"] as const;

const forkEditWeb = webPlugin("rgbkrk.fork-edit");
export const ForkEditPane = forkEditWeb.sidePart<undefined>("pane");

const OpenForkEditCommand: Command = {
	id: forkEditPlugin.id("open"),
	title: messages.message("openCommand"),
	icon: CallSplitIcon,
};

const isSessionRow = (row: RailRow): boolean =>
	row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name;

/** Deferred open when triggered from the sidebar right-click menu on a non-active session. */
let pendingOpenForSession: SessionId | null = null;
const activeOpeners = new Map<SessionId, () => void>();

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, OpenForkEditCommand);
	self.contribute(CodingRailActions, [
		{
			id: forkEditPlugin.id("menu-open"),
			title: messages.message("menuItem"),
			order: 74,
			icon: CallSplitIcon,
			appliesTo: isSessionRow,
			run: async (row, _ctx, links) => {
				if (row.kind !== "workspace") return;
				const sid = row.workspace as SessionId;
				const openHere = activeOpeners.get(sid);
				if (openHere) {
					openHere();
					return;
				}
				pendingOpenForSession = sid;
				links.open({ kind: "workspace", workspace: sid });
			},
		},
	]);
	self.contribute(SessionParts, [
		sidePart({
			token: ForkEditPane,
			title: messages.message("paneTitle"),
			icon: CallSplitIcon,
			component: ForkEditPaneView,
			opens: "open",
			tabs: "one",
		}),
	]);
	composerPart(self, {
		slot: "footer",
		part: forkEditPlugin.id("bridge"),
		component: ForkEditCommandBridge,
	});
});

function ForkEditCommandBridge({ where }: ComposerButtonProps) {
	const side = useSessionSide();
	const session = where.session;

	useCommand(OpenForkEditCommand, () => {
		if (session) side?.open(ForkEditPane);
	});

	useEffect(() => {
		if (!session || !side) return;
		const open = () => side.open(ForkEditPane);
		activeOpeners.set(session, open);
		if (pendingOpenForSession === session) {
			pendingOpenForSession = null;
			open();
		}
		return () => {
			if (activeOpeners.get(session) === open) activeOpeners.delete(session);
		};
	}, [session, side]);

	return null;
}

function ForkEditPaneView({ session }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const links = useLinks();

	const svcHold = useHeld(ForkEditService, EMPTY_PARAMS, NO_READ);
	const svcAction = useAction(svcHold.kind === "ready" ? svcHold.held : undefined);

	const located = useLocate({ kind: "workspace", workspace: session });
	const parentPlace: WorkspaceId | undefined =
		located.kind === "ready"
			? (located.path[located.path.length - 2]?.workspace ?? PI_WORKSPACE)
			: undefined;
	const sourceName = located.kind === "ready" ? (located.path.at(-1)?.name ?? "Session") : "Session";

	const placeHold = useWorkspace(parentPlace, NO_READ);
	const maker = placeHold.kind === "ready" ? placeHold.held.can.make : undefined;
	const makeAction = useAction(placeHold.kind === "ready" ? placeHold.held : undefined);

	const agentHold = useSessionAgent(session, AGENT_READ);
	const mainSetting =
		agentHold.kind === "ready"
			? agentHold.held.data.settings.rows.find((row) => row.conversation === agentHold.held.data.main)
			: undefined;
	const parentModel =
		agentHold.kind === "ready" ? (mainSetting?.model ?? agentHold.held.data.model) : undefined;
	const parentLocation =
		agentHold.kind === "ready" ? (mainSetting?.location ?? agentHold.held.data.location) : undefined;

	const [entries, setEntries] = useState<readonly EditableEntry[]>([]);
	const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
	const [upToEntryId, setUpToEntryId] = useState<number | undefined>(undefined);
	const [loading, setLoading] = useState(true);
	const [forking, setForking] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		if (svcHold.kind !== "ready") return;
		setLoading(true);
		setError(null);
		try {
			const res = await svcAction.overlap((ctx) => svcHold.held.plain.readEntries({ session }, ctx));
			if (res.kind === "done") {
				setEntries(res.value.entries);
				setDrafts({});
				if (res.value.error) setError(res.value.error);
			} else if (res.kind === "failed") {
				setError(res.error);
			}
		} finally {
			setLoading(false);
		}
	}, [svcHold, svcAction, session]);

	useEffect(() => {
		if (svcHold.kind === "ready") void load();
	}, [svcHold.kind, load]);

	const editedCount = useMemo(() => {
		let count = 0;
		for (const entry of entries) {
			if (upToEntryId !== undefined && entry.id > upToEntryId) continue;
			for (const part of entry.parts) {
				const key = `${entry.id}:${part.partIndex}`;
				if (drafts[key] !== undefined && drafts[key] !== part.text) count += 1;
			}
		}
		return count;
	}, [entries, drafts, upToEntryId]);

	const onFork = useCallback(async () => {
		if (forking || svcHold.kind !== "ready" || !maker) return;
		setForking(true);
		setError(null);
		try {
			const patches: EntryPatch[] = [];
			for (const entry of entries) {
				if (upToEntryId !== undefined && entry.id > upToEntryId) continue;
				const changedParts: Array<{ partIndex: number; text: string }> = [];
				for (const part of entry.parts) {
					const key = `${entry.id}:${part.partIndex}`;
					const next = drafts[key];
					if (next !== undefined && next !== part.text) {
						changedParts.push({ partIndex: part.partIndex, text: next });
					}
				}
				if (changedParts.length > 0) {
					patches.push({ id: entry.id, parts: changedParts });
				}
			}

			const forkName = `${sourceName} (Fork)`.slice(0, 64);
			const created = await makeAction.overlap((ctx) =>
				maker.makeWorkspace(
					{
						kind: SessionWorkspace.name,
						name: forkName,
						input: {
							...(parentModel ? { model: parentModel } : {}),
							...(parentLocation ? { location: { kind: "folder", location: parentLocation } } : {}),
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
			const targetSession = sessionOf(created.value.workspace);

			const patched = await svcAction.overlap((ctx) =>
				svcHold.held.plain.cloneAndPatch(
					{
						sourceSession: session,
						targetSession,
						patches,
						...(upToEntryId !== undefined ? { upToEntryId } : {}),
					},
					ctx,
				),
			);
			if (patched.kind === "failed") {
				setError(patched.error);
				return;
			}
			if (!patched.value.ok) {
				setError(patched.value.error ?? "Failed to clone session history.");
				return;
			}

			links.open({ kind: "workspace", workspace: targetSession });
		} finally {
			setForking(false);
		}
	}, [
		forking,
		svcHold,
		maker,
		entries,
		upToEntryId,
		drafts,
		sourceName,
		makeAction,
		parentModel,
		parentLocation,
		svcAction,
		session,
		links,
	]);

	return (
		<div className={styles.pane} data-fork-edit-pane="">
			<div className={styles.header}>
				<div className={styles.headerLeft}>
					<span className={styles.title}>{t("paneTitle")}</span>
					<span className={styles.subtitle}>
						{entries.length} turns
						{editedCount > 0 ? ` · ${editedCount} edited` : ""}
						{upToEntryId !== undefined ? ` · through #${upToEntryId}` : ""}
					</span>
				</div>
				<div className={styles.headerActions}>
					{upToEntryId !== undefined ? (
						<Button density="compact" hierarchy="tertiary" onClick={() => setUpToEntryId(undefined)}>
							{t("clearCutoff")}
						</Button>
					) : null}
					<Button density="compact" hierarchy="tertiary" onClick={() => void load()}>
						{t("refresh")}
					</Button>
					<Button density="compact" disabled={forking || entries.length === 0 || !maker} onClick={() => void onFork()}>
						{forking ? t("forking") : t("forkButton")}
					</Button>
				</div>
			</div>

			{error ? <p className={styles.error}>{error}</p> : null}

			<div className={styles.list}>
				{loading ? (
					<div className={styles.empty}>{t("loading")}</div>
				) : entries.length === 0 ? (
					<div className={styles.empty}>{t("empty")}</div>
				) : (
					entries.map((entry) => {
						const isCut = upToEntryId !== undefined && entry.id > upToEntryId;
						const isCutoff = upToEntryId === entry.id;
						return (
							<div className={`${styles.turn} ${isCut ? styles.turnCut : ""}`} key={entry.id}>
								<div className={styles.turnHead}>
									<span className={styles.turnMeta}>
										<span className={entry.kind === "user" ? styles.roleUser : styles.roleAssistant}>
											{entry.kind}
										</span>
										<span>#{entry.id}</span>
									</span>
									<Button
										density="compact"
										hierarchy={isCutoff ? "secondary" : "tertiary"}
										onClick={() => setUpToEntryId(isCutoff ? undefined : entry.id)}
									>
										{isCutoff ? t("clearCutoff") : t("throughHere")}
									</Button>
								</div>
								{entry.parts.map((part) => {
									const key = `${entry.id}:${part.partIndex}`;
									const val = drafts[key] ?? part.text;
									const isEdited = drafts[key] !== undefined && drafts[key] !== part.text;
									return (
										<div className={styles.partBlock} key={key}>
											<span className={styles.partLabel}>
												{part.kind === "thinking" ? t("thinkingLabel") : t("messageLabel")}
											</span>
											<textarea
												aria-label={`${entry.kind} #${entry.id} ${part.kind}`}
												className={`${styles.editor} ${part.kind === "thinking" ? styles.editorThinking : ""} ${isEdited ? styles.editorEdited : ""}`}
												disabled={isCut}
												onChange={(e) => {
													const next = e.target.value;
													setDrafts((prev) => ({ ...prev, [key]: next }));
												}}
												rows={Math.min(10, Math.max(2, val.split("\n").length))}
												value={val}
											/>
										</div>
									);
								})}
							</div>
						);
					})
				)}
			</div>
		</div>
	);
}
