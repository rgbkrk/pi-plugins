// Elanor Elements Suite: interactive dockable side pane showcasing @earendil-works/elanor-react primitives
// so Kyle can visually inspect and annotate them live with Page Annotate to evolve kyle-ui and nteract.

import {
	Blockquote,
	Button,
	Checkbox,
	Chip,
	CodeSnippet,
	CopyButton,
	Heading,
	IconButton,
	InlineCode,
	Input,
	KeyboardKey,
	KeyboardShortcut,
	KeyValue,
	Marker,
	Mention,
	Meter,
	Notice,
	ProgressiveDisclosure,
	SegmentedControl,
	Separator,
	SkeletonText,
	Switch,
	Table,
	Text,
	TextArea,
} from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	type Command,
	command,
	DescriptionIcon,
	EditIcon,
	LayersIcon,
	plugin as webPlugin,
	useCommand,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { composerPart, SessionParts, sidePart, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useRef, useState } from "react";
import { messages } from "./messages.ts";
import { elanorSuitePlugin } from "./plugin.ts";
import styles from "./suite.module.css";

const suiteWeb = webPlugin("rgbkrk.elanor-suite");

/** Dockable session side pane rendering the live Elanor Elements Suite. */
export const ElanorSuitePane = suiteWeb.sidePart<undefined>("suite");

const OpenSuiteCommand: Command = {
	id: elanorSuitePlugin.id("open"),
	title: messages.message("openCommand"),
	icon: LayersIcon,
};

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, OpenSuiteCommand);
	self.contribute(SessionParts, [
		sidePart({
			token: ElanorSuitePane,
			title: messages.message("title"),
			icon: LayersIcon,
			component: () => <ElanorSuiteView />,
			opens: "menu",
			keepMounted: true,
		}),
	]);
	composerPart(self, {
		slot: "footer",
		part: elanorSuitePlugin.id("command-hook"),
		component: SuiteCommandHook,
	});
});

/** Invisible hook inside sessions so `⌘K → Open Elanor Elements Suite` opens/focuses the side pane. */
function SuiteCommandHook() {
	const side = useSessionSide();
	useCommand(OpenSuiteCommand, () => {
		side?.open(ElanorSuitePane);
	});
	return null;
}

const SECTIONS = [
	["type", "Typography"],
	["buttons", "Buttons"],
	["inputs", "Inputs"],
	["data", "Data & Tables"],
	["chips", "Chips & Markers"],
	["notices", "Notices"],
	["code", "Code"],
	["tokens", "Tokens"],
] as const;

const TOKEN_SWATCHES = [
	["canvas", "var(--semantic-color-background-canvas)"],
	["surface", "var(--semantic-color-background-surface)"],
	["fill-primary", "var(--semantic-color-background-fill-primary)"],
	["fill-secondary", "var(--semantic-color-background-fill-secondary)"],
	["border-primary", "var(--semantic-color-border-primary)"],
	["border-secondary", "var(--semantic-color-border-secondary)"],
	["text-primary", "var(--semantic-color-text-primary)"],
	["text-secondary", "var(--semantic-color-text-secondary)"],
] as const;

function ElanorSuiteView() {
	const { t } = useMessages(messages);
	const paneRef = useRef<HTMLDivElement>(null);
	const [inputVal, setInputVal] = useState("nteract notebook workspace");
	const [areaVal, setAreaVal] = useState("Flat hairline rules, tabular monospace metadata, and restrained color.");
	const [switchOn, setSwitchOn] = useState(true);
	const [checked, setChecked] = useState(true);
	const [segment, setSegment] = useState("editorial");
	const [skin, setSkin] = useState<"elanor" | "shadcn" | "cream">("shadcn");

	const jumpTo = (id: string) => {
		const el = paneRef.current?.querySelector(`[data-suite-section="${id}"]`);
		if (el instanceof HTMLElement) el.scrollIntoView({ behavior: "smooth", block: "start" });
	};

	return (
		<div className={styles.pane} data-elanor-suite="" data-suite-skin={skin} ref={paneRef}>
			<div className={styles.header}>
				<div className={styles.headerTop}>
					<span className={styles.title}>{t("title")}</span>
					<div aria-label="Theme skin" className={styles.skinSwitcher} role="group">
						{(
							[
								["elanor", "Elanor"],
								["shadcn", "shadcn / nteract"],
								["cream", "nteract Cream"],
							] as const
						).map(([id, label]) => (
							<button
								className={styles.skinBtn}
								data-active={skin === id ? "true" : undefined}
								key={id}
								onClick={() => setSkin(id)}
								type="button"
							>
								{label}
							</button>
						))}
					</div>
				</div>
				<nav aria-label="Component sections" className={styles.nav}>
					{SECTIONS.map(([id, label]) => (
						<button className={styles.navBtn} key={id} onClick={() => jumpTo(id)} type="button">
							{label}
						</button>
					))}
				</nav>
			</div>

			<div className={styles.sections}>
				{/* 1. Typography & Prose */}
				<section className={styles.section} data-suite-section="type">
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionTitle}>Typography &amp; inline primitives</h3>
						<span className={styles.sectionMeta}>Heading · Text · InlineCode · Blockquote · Mention</span>
					</div>
					<div className={styles.column}>
						<Heading level={2}>Editorial Clarity Over Dashboard Chrome</Heading>
						<Text>
							Body copy sits comfortably alongside <InlineCode>--semantic-color-text-primary</InlineCode>, inline{" "}
							<Mention>@Kylekelley</Mention> references, and crisp shortcuts like{" "}
							<KeyboardShortcut>
								<KeyboardKey>⌘</KeyboardKey>
								<KeyboardKey>⇧</KeyboardKey>
								<KeyboardKey>R</KeyboardKey>
							</KeyboardShortcut>
							.
						</Text>
						<Blockquote>
							Good workspace UI recedes into the background until you need to inspect or act on something.
						</Blockquote>
					</div>
				</section>

				{/* 2. Buttons & Actions */}
				<section className={styles.section} data-suite-section="buttons">
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionTitle}>Buttons &amp; actions</h3>
						<span className={styles.sectionMeta}>Button · IconButton · CopyButton</span>
					</div>
					<div className={styles.column}>
						<span className={styles.label}>Hierarchies (default density)</span>
						<div className={styles.row}>
							<Button hierarchy="primary">Primary</Button>
							<Button hierarchy="secondary">Secondary</Button>
							<Button hierarchy="tertiary">Tertiary</Button>
							<Button hierarchy="primary" semantic="negative">
								Delete
							</Button>
							<Button disabled hierarchy="primary">
								Disabled
							</Button>
						</div>
						<span className={styles.label}>Compact density &amp; icon controls</span>
						<div className={styles.row}>
							<Button density="compact" hierarchy="primary">
								Apply
							</Button>
							<Button density="compact" hierarchy="secondary">
								Preview
							</Button>
							<Button density="compact" hierarchy="tertiary">
								Cancel
							</Button>
							<IconButton aria-label="Add" hierarchy="tertiary">
								<AddIcon />
							</IconButton>
							<IconButton aria-label="Edit" hierarchy="tertiary">
								<EditIcon />
							</IconButton>
							<CopyButton aria-label="Copy snippet" copiedLabel="Copied" value="git:github.com/rgbkrk/pi-plugins" />
						</div>
					</div>
				</section>

				{/* 3. Inputs & Toggles */}
				<section className={styles.section} data-suite-section="inputs">
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionTitle}>Inputs, toggles &amp; segmented controls</h3>
						<span className={styles.sectionMeta}>Input · TextArea · Switch · Checkbox · SegmentedControl</span>
					</div>
					<div className={styles.column}>
						<Input
							aria-label="Sample input"
							onValueChange={(v: string) => setInputVal(v)}
							value={inputVal}
						/>
						<TextArea
							aria-label="Sample textarea"
							onValueChange={(v: string) => setAreaVal(v)}
							value={areaVal}
						/>
						<div className={styles.row}>
							<label className={styles.controlItem}>
								<Switch.Root checked={switchOn} onCheckedChange={setSwitchOn}>
									<Switch.Thumb />
								</Switch.Root>
								<span>Live sync ({switchOn ? "on" : "off"})</span>
							</label>
							<label className={styles.controlItem}>
								<Checkbox.Root checked={checked} onCheckedChange={setChecked}>
									<Checkbox.Indicator />
								</Checkbox.Root>
								<span>Include context</span>
							</label>
						</div>
						<div>
							<SegmentedControl.Root
								onValueChange={(vals: string[]) => {
									if (vals[0]) setSegment(vals[0]);
								}}
								value={[segment]}
							>
								<SegmentedControl.Item value="editorial">Editorial</SegmentedControl.Item>
								<SegmentedControl.Item value="compact">Compact</SegmentedControl.Item>
								<SegmentedControl.Item value="raw">Raw</SegmentedControl.Item>
							</SegmentedControl.Root>
						</div>
					</div>
				</section>

				{/* 4. Data, KeyValue, Table & Meter */}
				<section className={styles.section} data-suite-section="data">
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionTitle}>Data, key-value &amp; meters</h3>
						<span className={styles.sectionMeta}>KeyValue · Table · Meter</span>
					</div>
					<div className={styles.column}>
						<KeyValue.Grid>
							<KeyValue.Key>Workspace</KeyValue.Key>
							<KeyValue.Value>~/projects/nteract</KeyValue.Value>
							<KeyValue.Key>Corpus size</KeyValue.Key>
							<KeyValue.Value>15,894 prompts (SQLite FTS5)</KeyValue.Value>
							<KeyValue.Key>Median latency</KeyValue.Key>
							<KeyValue.Value>1,197 ms</KeyValue.Value>
						</KeyValue.Grid>
						<Meter.Root max={100} value={68}>
							<Meter.Label>Context window</Meter.Label>
							<Meter.Track>
								<Meter.Indicator />
							</Meter.Track>
							<Meter.Value />
						</Meter.Root>
						<Table.Container>
							<Table.Root>
								<Table.Head>
									<Table.Row>
										<Table.HeaderCell>Plugin</Table.HeaderCell>
										<Table.HeaderCell>Version</Table.HeaderCell>
										<Table.HeaderCell>Surface</Table.HeaderCell>
									</Table.Row>
								</Table.Head>
								<Table.Body>
									<Table.Row>
										<Table.Cell>
											<Table.CellPrimary>rgbkrk.composer</Table.CellPrimary>
											<Table.CellSecondary>Wordgard 0.8 rich composer</Table.CellSecondary>
										</Table.Cell>
										<Table.Cell>0.4.6</Table.Cell>
										<Table.Cell>Composer token</Table.Cell>
									</Table.Row>
									<Table.Row>
										<Table.Cell>
											<Table.CellPrimary>rgbkrk.ghost-author</Table.CellPrimary>
											<Table.CellSecondary>SQLite FTS5 + GPT-6 Luna</Table.CellSecondary>
										</Table.Cell>
										<Table.Cell>0.1.9</Table.Cell>
										<Table.Cell>Ghost widget + Side pane</Table.Cell>
									</Table.Row>
								</Table.Body>
							</Table.Root>
						</Table.Container>
					</div>
				</section>

				{/* 5. Chips & Markers */}
				<section className={styles.section} data-suite-section="chips">
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionTitle}>Chips &amp; markers</h3>
						<span className={styles.sectionMeta}>Chip · Marker</span>
					</div>
					<div className={styles.row}>
						<Chip.Root density="compact" variant="soft">
							<Chip.Icon>
								<DescriptionIcon />
							</Chip.Icon>
							<Chip.Label>schema.ts</Chip.Label>
						</Chip.Root>
						<Chip.Root density="compact" semantic="warning" variant="soft">
							<Chip.Label>Unavailable file</Chip.Label>
						</Chip.Root>
						<Chip.Root density="compact" variant="outline">
							<Chip.Label>Outline chip</Chip.Label>
						</Chip.Root>
						<Marker.Root>
							<Marker.Label>Marker label</Marker.Label>
						</Marker.Root>
					</div>
				</section>

				{/* 6. Notices & Progressive Disclosure */}
				<section className={styles.section} data-suite-section="notices">
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionTitle}>Notices &amp; disclosures</h3>
						<span className={styles.sectionMeta}>Notice · ProgressiveDisclosure</span>
					</div>
					<div className={styles.column}>
						<Notice.Root semantic="information">
							<Notice.Icon />
							<Notice.Title>Informational notice for calm status updates.</Notice.Title>
						</Notice.Root>
						<Notice.Root semantic="warning">
							<Notice.Icon />
							<Notice.Title>Warning notice when something needs attention.</Notice.Title>
						</Notice.Root>
						<Notice.Root semantic="negative">
							<Notice.Icon />
							<Notice.Title>Negative notice for refused actions or errors.</Notice.Title>
						</Notice.Root>
						<ProgressiveDisclosure.Root>
							<ProgressiveDisclosure.Trigger>Inspect underlying configuration</ProgressiveDisclosure.Trigger>
							<ProgressiveDisclosure.Panel>
								<Text>
									ProgressiveDisclosure keeps secondary detail out of the primary reading flow until requested.
								</Text>
							</ProgressiveDisclosure.Panel>
						</ProgressiveDisclosure.Root>
					</div>
				</section>

				{/* 7. Code & Skeletons */}
				<section className={styles.section} data-suite-section="code">
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionTitle}>Code snippets &amp; loading skeletons</h3>
						<span className={styles.sectionMeta}>CodeSnippet · SkeletonText · Separator</span>
					</div>
					<div className={styles.column}>
						<CodeSnippet
							actions={
								<CopyButton
									aria-label="Copy code"
									copiedLabel="Copied"
									value="const state = GardState.create({ config: composerSchemaExtensions() });"
								/>
							}
						>
							{"const state = GardState.create({ config: composerSchemaExtensions() });"}
						</CodeSnippet>
						<Separator />
						<SkeletonText lines={2} />
					</div>
				</section>

				{/* 8. Semantic Tokens */}
				<section className={styles.section} data-suite-section="tokens">
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionTitle}>Semantic color tokens</h3>
						<span className={styles.sectionMeta}>Live host CSS custom properties</span>
					</div>
					<div className={styles.swatches}>
						{TOKEN_SWATCHES.map(([name, cssVar]) => (
							<div className={styles.swatch} key={name}>
								<span className={styles.swatchBox} style={{ background: cssVar }} />
								<span className={styles.swatchName}>{name}</span>
							</div>
						))}
					</div>
				</section>
			</div>
		</div>
	);
}
