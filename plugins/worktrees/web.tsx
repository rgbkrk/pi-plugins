// Web facet for `rgbkrk.worktrees`:
// 1. Hover `+` button on sidebar Project folders -> straight to New Session in that project (bypassing Things modal).
// 2. `New worktree` toggle on New Session screens (auto-disabled when the folder is not a git repo, with APFS CoW
//    clone preview & optional branch slug).
// 3. Active worktree bar in sessions living under `~/.pi-worktrees/` with 1-click discard/remove cleanup.

import { Button } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, sessionOf, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	createPortal,
	pageHold,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useNearestDefaults, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ProbeResult, WorktreesService } from "./contract.ts";
import { messages } from "./messages.ts";
import { worktreesPlugin } from "./plugin.ts";
import styles from "./worktrees.module.css";

const NO_READ = [] as const;
const EMPTY_PARAMS = {} as const;
const AGENT_LOC_READ = ["location", "settings", "main"] as const;

/** Shared start-session hook so `rgbkrk.composer` can create the session inside a fresh worktree when toggled ON. */
export type StartWorktreeHook = (args: {
	readonly workspace: WorkspaceId;
}) => Promise<SessionId | null>;

const START_HOOK_KEY = Symbol.for("rgbkrk.worktrees.start-hook.v1");

function setStartWorktreeHook(workspace: WorkspaceId, hook: StartWorktreeHook | null): void {
	const g = globalThis as Record<symbol, Map<WorkspaceId, StartWorktreeHook> | undefined>;
	let map = g[START_HOOK_KEY];
	if (!map) {
		map = new Map();
		g[START_HOOK_KEY] = map;
	}
	if (hook === null) map.delete(workspace);
	else map.set(workspace, hook);
}

/** Called by `rgbkrk.composer` right before `handOver` on a New Session screen if `New worktree` is active. */
export function getStartWorktreeHook(workspace: WorkspaceId): StartWorktreeHook | undefined {
	const g = globalThis as Record<symbol, Map<WorkspaceId, StartWorktreeHook> | undefined>;
	return g[START_HOOK_KEY]?.get(workspace);
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	pageHold(self, ProjectQuickPlusHold);
	composerPart(self, {
		slot: "below",
		part: worktreesPlugin.id("bar"),
		component: WorktreeComposerSlot,
	});
});

// --- 1. Direct "+" button on sidebar Project folders -> straight to New Session in that project ---

type PlusSlot = { readonly workspace: WorkspaceId; readonly el: HTMLElement };

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function ProjectQuickPlusHold() {
	const { t } = useMessages(messages);
	const links = useLinks();
	const [slots, setSlots] = useState<readonly PlusSlot[]>([]);

	useEffect(() => {
		if (typeof document === "undefined") return;
		const slotMap = new Map<WorkspaceId, HTMLElement>();
		let rafId: number | null = null;

		const sync = () => {
			rafId = null;
			const active = new Set<WorkspaceId>();
			const markedRows = new Set<HTMLElement>();
			const navs = document.querySelectorAll("nav");
			for (const nav of navs) {
				// Project folder rows have a fold/expand button (`aria-expanded`) that is NOT a `…` popover menu button
				// (`aria-haspopup="menu"`), so session rows are never matched.
				const foldBtns = nav.querySelectorAll<HTMLButtonElement>(
					"button[aria-expanded]:not([aria-haspopup])",
				);
				for (const btn of foldBtns) {
					const row = btn.closest("li") ?? btn.parentElement;
					if (!(row instanceof HTMLElement)) continue;
					// Only match the row's own link (first direct link before any nested list).
					const anchor = row.querySelector<HTMLAnchorElement>(":scope > a[href], :scope > div > a[href]");
					if (!anchor) continue;
					const match = UUID_RE.exec(anchor.getAttribute("href") ?? "");
					if (!match) continue;
					const ws = match[0] as WorkspaceId;
					const hostRow = anchor.parentElement instanceof HTMLElement ? anchor.parentElement : row;
					hostRow.setAttribute("data-rgbkrk-project-row", "1");
					markedRows.add(hostRow);
					active.add(ws);
					let slot = slotMap.get(ws);
					if (!slot || !slot.isConnected) {
						slot = document.createElement("span");
						slot.className = styles.railPlusSlot;
						slot.setAttribute("data-rgbkrk-project-plus", ws);
						slotMap.set(ws, slot);
					}
					if (slot.parentElement !== hostRow) {
						hostRow.appendChild(slot);
					}
				}
			}

			for (const prev of document.querySelectorAll<HTMLElement>("[data-rgbkrk-project-row='1']")) {
				if (!markedRows.has(prev)) prev.removeAttribute("data-rgbkrk-project-row");
			}

			for (const [ws, slot] of slotMap.entries()) {
				if (!active.has(ws)) {
					slot.remove();
					slotMap.delete(ws);
				}
			}

			setSlots((prev) => {
				const next: PlusSlot[] = [];
				for (const [workspace, el] of slotMap.entries()) next.push({ workspace, el });
				if (
					prev.length === next.length &&
					prev.every((p, i) => p.workspace === next[i]!.workspace && p.el === next[i]!.el)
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
			for (const el of document.querySelectorAll<HTMLElement>("[data-rgbkrk-project-row='1']")) {
				el.removeAttribute("data-rgbkrk-project-row");
			}
			for (const slot of slotMap.values()) slot.remove();
			slotMap.clear();
		};
	}, []);

	return (
		<>
			{slots.map((slot) =>
				createPortal(
					<button
						aria-label={t("newSessionHere")}
						className={styles.railPlusBtn}
						onClick={(event) => {
							event.preventDefault();
							event.stopPropagation();
							links.open({ kind: "workspace", workspace: slot.workspace });
						}}
						title={t("newSessionHere")}
						type="button"
					>
						<AddIcon />
					</button>,
					slot.el,
				),
			)}
		</>
	);
}

// --- 2. Composer slot: New Session worktree toggle OR active worktree cleanup bar ---

function WorktreeComposerSlot(props: ComposerButtonProps) {
	if (props.where.session === undefined) {
		return <WorktreeNewSessionBar workspace={props.where.workspace} />;
	}
	return <WorktreeActiveSessionBar session={props.where.session} />;
}

function WorktreeNewSessionBar({ workspace }: { readonly workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const defaultsHold = useNearestDefaults(workspace);
	const defaults = defaultsHold.kind === "ready" ? defaultsHold.defaults : undefined;
	const loc = defaults?.location;
	const folderPath = loc && loc.kind === "folder" ? loc.location.folder : undefined;
	const folderMachine = loc && loc.kind === "folder" ? loc.location.machine : undefined;

	const svcHold = useHeld(WorktreesService, EMPTY_PARAMS, NO_READ);
	const svcAction = useAction(svcHold.kind === "ready" ? svcHold.held : undefined);

	const placeHold = useWorkspace(workspace, NO_READ);
	const maker = placeHold.kind === "ready" ? placeHold.held.can.make : undefined;
	const makeAction = useAction(placeHold.kind === "ready" ? placeHold.held : undefined);

	const [probe, setProbe] = useState<ProbeResult | null>(null);
	const [enabled, setEnabled] = useState(false);
	const [branch, setBranch] = useState("");
	const [profileId, setProfileId] = useState<string>("");
	const [creating, setCreating] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!folderPath || svcHold.kind !== "ready") {
			setProbe(null);
			setEnabled(false);
			setProfileId("");
			return;
		}
		let cancelled = false;
		void svcAction
			.overlap((ctx) => svcHold.held.plain.probe({ path: folderPath }, ctx))
			.then((res) => {
				if (!cancelled && res.kind === "done") {
					setProbe(res.value);
					setProfileId(res.value.profiles[0]?.id ?? "");
					if (!res.value.isGit) setEnabled(false);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [folderPath, svcHold, svcAction]);

	const latest = useRef({
		enabled,
		branch,
		profileId,
		folderPath,
		folderMachine,
		defaults,
		maker,
		makeAction,
		svcHold,
		svcAction,
		links,
	});
	latest.current = {
		enabled,
		branch,
		profileId,
		folderPath,
		folderMachine,
		defaults,
		maker,
		makeAction,
		svcHold,
		svcAction,
		links,
	};

	useEffect(() => {
		if (!enabled) {
			setStartWorktreeHook(workspace, null);
			return;
		}
		const hook: StartWorktreeHook = async () => {
			const cur = latest.current;
			if (!cur.folderPath || !cur.folderMachine || !cur.maker || cur.svcHold.kind !== "ready") return null;
			const svcHeld = cur.svcHold.held;
			const maker = cur.maker;
			const repoPath = cur.folderPath;
			const machine = cur.folderMachine;
			setCreating(true);
			setError(null);
			try {
				const createdWt = await cur.svcAction.overlap((ctx) =>
					svcHeld.plain.create(
						{
							repoPath,
							...(cur.branch.trim() !== "" ? { branch: cur.branch.trim() } : {}),
							...(cur.profileId !== "" ? { profile: cur.profileId } : {}),
						},
						ctx,
					),
				);
				if (createdWt.kind === "failed") {
					setError(createdWt.error);
					return null;
				}
				const createdWs = await cur.makeAction.overlap((ctx) =>
					maker.makeWorkspace(
						{
							kind: SessionWorkspace.name,
							name: "New session",
							input: {
								...(cur.defaults?.model ? { model: cur.defaults.model } : {}),
								location: { kind: "folder", location: { machine, folder: createdWt.value.path } },
								nameFromFirstMessage: true,
							},
						},
						ctx,
					),
				);
				if (createdWs.kind === "failed") {
					setError(createdWs.error);
					return null;
				}
				const newSession = sessionOf(createdWs.value.workspace);
				cur.links.open({ kind: "workspace", workspace: newSession });
				return newSession;
			} finally {
				setCreating(false);
			}
		};
		setStartWorktreeHook(workspace, hook);
		return () => setStartWorktreeHook(workspace, null);
	}, [enabled, workspace]);

	if (!folderPath) return null;
	const isGit = probe?.isGit ?? false;

	return (
		<div className={styles.bar} data-worktree-start-bar="">
			{creating ? (
				<span className={styles.creating}>
					<span className={styles.pulseDot} />
					<span>Creating worktree from {probe?.baseRef ?? "origin/main"}…</span>
				</span>
			) : (
				<>
					<label className={`${styles.toggleLabel} ${!isGit ? styles.toggleLabelDisabled : ""}`}>
						<input
							checked={enabled && isGit}
							className={styles.checkbox}
							disabled={!isGit}
							onChange={(e) => setEnabled(e.target.checked)}
							type="checkbox"
						/>
						<span>{t("newWorktree")}</span>
					</label>
					{!isGit && probe !== null ? <span className={styles.meta}>{t("notGitRepo")}</span> : null}
					{isGit && enabled && probe && probe.profiles.length > 0 ? (
						<select
							aria-label="Worktree profile"
							className={styles.profileSelect}
							onChange={(e) => setProfileId(e.target.value)}
							value={profileId}
						>
							{probe.profiles.map((p) => (
								<option key={p.id} value={p.id}>
									{p.label}
								</option>
							))}
						</select>
					) : null}
					{isGit && enabled ? (
						<input
							aria-label={t("branchPlaceholder")}
							className={styles.branchInput}
							onChange={(e) => setBranch(e.target.value)}
							placeholder={t("branchPlaceholder")}
							type="text"
							value={branch}
						/>
					) : null}
					{isGit && probe?.baseRef ? <span className={styles.meta}>from {probe.baseRef}</span> : null}
					{isGit && probe && probe.defaultClonePaths.length > 0 ? (
						<span className={styles.meta}>
							clone:{" "}
							{(probe.profiles.find((p) => p.id === profileId)?.clone ?? probe.defaultClonePaths).join(", ")}
						</span>
					) : null}
				</>
			)}
			{error ? <span className={styles.error}>{error}</span> : null}
		</div>
	);
}

function WorktreeActiveSessionBar({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const agentHold = useSessionAgent(session, AGENT_LOC_READ);
	const loc =
		agentHold.kind === "ready"
			? (agentHold.held.data.settings.rows.find((row) => row.conversation === agentHold.held.data.main)?.location ??
				agentHold.held.data.location)
			: undefined;
	const wtPath = loc?.folder;
	const isManagedPath = typeof wtPath === "string" && wtPath.includes("/.pi-worktrees/");

	const svcHold = useHeld(WorktreesService, EMPTY_PARAMS, NO_READ);
	const svcAction = useAction(svcHold.kind === "ready" ? svcHold.held : undefined);

	const [branch, setBranch] = useState<string>("");
	const [repoRoot, setRepoRoot] = useState<string>("");
	const [dirty, setDirty] = useState(false);
	const [confirmDirty, setConfirmDirty] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [removed, setRemoved] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!isManagedPath || !wtPath || svcHold.kind !== "ready") return;
		let cancelled = false;
		void svcAction
			.overlap((ctx) => svcHold.held.plain.probe({ path: wtPath }, ctx))
			.then((res) => {
				if (!cancelled && res.kind === "done" && res.value.isGit) {
					setBranch(res.value.branch ?? "");
					setRepoRoot(res.value.repoRoot ?? "");
					const selfWt = res.value.worktrees.find((w) => w.path === wtPath);
					setDirty(selfWt?.dirty ?? false);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [isManagedPath, wtPath, svcHold, svcAction]);

	const onOpenMain = useCallback(() => {
		if (!repoRoot || svcHold.kind !== "ready") return;
		void svcAction.overlap((ctx) => svcHold.held.plain.openPath({ path: repoRoot }, ctx));
	}, [repoRoot, svcHold, svcAction]);

	const onRemove = useCallback(async () => {
		if (!wtPath || svcHold.kind !== "ready" || removing) return;
		if (dirty && !confirmDirty) {
			setConfirmDirty(true);
			return;
		}
		setRemoving(true);
		setError(null);
		try {
			const res = await svcAction.overlap((ctx) =>
				svcHold.held.plain.remove({ path: wtPath, force: true }, ctx),
			);
			if (res.kind === "done" && res.value.ok) {
				setRemoved(true);
			} else if (res.kind === "done" && res.value.error) {
				setError(res.value.error);
			} else if (res.kind === "failed") {
				setError(res.error);
			}
		} finally {
			setRemoving(false);
		}
	}, [wtPath, svcHold, svcAction, removing, dirty, confirmDirty]);

	if (!isManagedPath || !wtPath) return null;
	const shortPath = wtPath.replace(/^\/Users\/[^/]+/, "~");

	return (
		<div className={styles.bar} data-worktree-active-bar="">
			<span className={styles.tag}>{t("worktreeLabel")}</span>
			<span className={styles.branchName}>{branch || shortPath}</span>
			<span className={styles.pathMeta} title={wtPath}>
				{shortPath}
			</span>
			{dirty && !removed ? (
				<>
					<span className={styles.dirtyDot} />
					<span className={styles.meta}>{t("dirty")}</span>
				</>
			) : null}
			<span className={styles.spacer} />
			{repoRoot ? (
				<Button density="compact" hierarchy="tertiary" onClick={onOpenMain} title={repoRoot}>
					{t("openMain")}
				</Button>
			) : null}
			{removed ? (
				<span className={styles.meta}>{t("removed")}</span>
			) : (
				<Button density="compact" disabled={removing} hierarchy="tertiary" onClick={() => void onRemove()}>
					{removing ? t("removing") : confirmDirty ? t("confirmDiscard") : t("removeWorktree")}
				</Button>
			)}
			{error ? <span className={styles.error}>{error}</span> : null}
		</div>
	);
}
