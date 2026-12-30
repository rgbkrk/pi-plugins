## [0.12.1]

### Fixed

- **New Worktree sessions preserve chosen model & thinking level** (`plugins/worktrees/web.tsx`, `plugins/composer/web.tsx`): instead of bypassing `StartComposer` with `defaults.model` (which silently reverted custom picks like `splash-local` back to the workspace default), `rgbkrk.worktrees` now provisions the worktree first, lets `StartComposer` create the session natively with your exact chosen model/thinking/privacy, and moves the session's folder into the new worktree via `AgentKind.can.configure.moveLocation` before the first message is delivered.

## [0.12.0]

### Added

- **`rgbkrk.fork-edit` ("Fork & Edit"):** counterfactual session forking with editable assistant thoughts and messages (`plugins/fork-edit/`):
  - Right-click any session in the sidebar → **Fork & edit history** (or run **`⌘K` → Fork & Edit: Edit history and fork session**) to open the dockable **Fork & Edit** side pane.
  - Edit any prior `user` or `assistant` turn's **`Thinking`** and **`Message`** blocks, and optionally set a **`Fork through here`** cutoff to rewind past later turns.
  - Clicking **Fork with edits** creates a new `SessionWorkspace` in the same project (inheriting model & folder/worktree), snapshots the parent's `store.sqlite` safely via SQLite `VACUUM INTO`, patches `"pi.harness.durable:entries"` (stripping cryptographic thinking signatures on edited thoughts), and opens the forked session without mutating the original (`44/44` unit + `1/1` page test passing, `0` `tsc` errors).

## [0.11.5]

### Added

- **Right-click / `…` session menu: Copy session link & Copy session ID** (`plugins/threads/web.tsx`): contributed native `CodingRailActions` entries (between *Share…* and *Settings*) on every session row in Pi Roam's sidebar to copy the canonical persistent session URL or raw session UUID.

## [0.11.4]

### Fixed

- **Automatic session naming race condition** (`plugins/composer/web.tsx`): split `HandedSendRunner` into two effects so naming waits for both `sender.submit` to land (preventing `nameFromFirstMessage` from overwriting our title) and `ComposerRefiner` / `Workspace` holds to become ready instead of bailing out while `loading`.

## [0.11.3]

### Improved

- **Cleaner `!` terminal strip** (`plugins/composer/composer.module.css`): removed the `↵ run` right-edge `::after` hint and tightened horizontal padding.

## [0.11.2]

### Fixed

- **Bang-line terminal CSS selector** (`plugins/composer/composer.module.css`): targeted `.editorHost` (instead of unused `.editor`) so `!command` lines immediately render with the `1px`-bordered monospace terminal strip, violet `!` sigil, and `↵ run` hint.

## [0.11.1]

### Improved

- **Live terminal-line styling for `!` commands in `rgbkrk.composer`** (`plugins/composer/schema.ts`, `composer.module.css`): added `bangDecoration` so typing `!` at the start of any paragraph immediately renders it as a `1px`-bordered monospace terminal strip with a highlighted `!` prompt sigil and a quiet `↵ run` hint on the right (full light/dark theme parity).

## [0.11.0]

### Added

- **`!` inline shell commands & `⌘Enter`-only submit in `rgbkrk.composer`** (`plugins/composer/bang.ts`, `contract.ts`, `server.ts`, `web.tsx`, `test/bang.test.ts`):
  - Person-only `ComposerShell` remote executes `!command` lines in the session's actual machine and folder (checking `SessionAccess` + `Machine` `Use` permissions; 16 KB tail / 500 lines / 20s timeout).
  - Pressing `Enter` on a `!command` line runs it locally and inserts its output into the draft as scratch space without waking the model.
  - `Enter` and `Shift+Enter` insert newlines elsewhere; **`⌘Enter`** or the Send button submits to the model (or runs locally if the entire draft is a bare `!command` line).
  - Audited and fixed 3 TypeScript types in `bang.test.ts` (`43/43` unit + `1/1` page test passing, `0` `tsc` errors).

## [0.10.1]

### Added

- **One-click Archive on nested sidebar threads** (`plugins/threads/web.tsx`, `threads.module.css`): hovering any nested thread row under its parent session now reveals an Archive icon button that marks the thread archived in `ThreadsStore` and moves its underlying `SessionWorkspace` into Pi Roam's native Archive.

## [0.10.0]

### Added

- **Automatic short topical session naming for all new sessions** (`plugins/composer/contract.ts`, `server.ts`, `web.tsx`):
  - When a new session's first message is sent (normal New Session or New Worktree), `HandedSendRunner` fires `ComposerRefiner.nameSession` asynchronously in parallel (zero send delay) and renames the session via `Workspace.can.rename.setName` to a concise 2–5 word topical title (max 48 chars) for clean sidebars and `@` mentions.
  - Fallback chain: local **`thinkingmachines/Inkling-2-Mini`** (`splash-local`, 2.5s timeout) → Kilo Gateway **`thinkingmachines/inkling-2-small`** (6s timeout) → **`thinkingmachines/inkling-2-mini`** → Pi Roam's default first-message prompt name (`36/36` unit + `1/1` page test passing, `0` `tsc` errors).

## [0.9.3]

### Improved

- **Worktree creation progress affordance** (`plugins/worktrees/web.tsx`, `worktrees.module.css`): immediately displays a pulsing `"Creating worktree from origin/main…"` indicator in the New Session bar while `git fetch` + `git worktree add` + APFS cloning is in flight.

## [0.9.2]

### Added

- **Global `~/.pi-worktrees/config.json` profiles, `origin/main` fetch, and active worktree UI** (`plugins/worktrees/`):
  - Reads per-repo config and named profiles (e.g. `nteract pages` vs `nteract`) from global `~/.pi-worktrees/config.json` so no git repo is ever polluted, with an inline profile picker on the New Session screen.
  - Fetches `origin/main` (8s timeout) before creating worktrees, gracefully falling back to last-known `origin/main` when offline (or `HEAD` if no `origin` remote exists).
  - Active worktree session bar now displays the worktree path + branch, a one-click **Main checkout** button (`openPath`), and **Remove worktree** / **Discard changes & remove** (`34/34` unit + `1/1` page test passing, `0` `tsc` errors).

## [0.9.1]

### Fixed

- **Sidebar row wrapping & Project-only `+` targeting** (`plugins/worktrees/web.tsx`, `worktrees.module.css`): excluded `aria-haspopup="menu"` (`…`) buttons so only actual Project folder rows get the hover `+` button (never session rows), and positioned `.railPlusSlot` absolutely to the left of `…` so Pi Roam's sidebar CSS Grid never wraps timestamps or icons onto a second line.

## [0.9.0]

### Added

- **`rgbkrk.worktrees` ("Worktrees"):** fast git worktree isolation for Pi Roam (`plugins/worktrees/`):
  - **Direct `+` on Project folders in the sidebar:** hover any Project folder and click `+` to jump straight to the New Session screen scoped to that project (instead of the multi-item Things modal).
  - **`New worktree` toggle on New Session screens:** probes the project folder for git readiness (disabled for non-git folders), lets you optionally type a branch name, and when toggled on provisions a worktree under `~/.pi-worktrees/<repo>/<branch>` with **macOS APFS copy-on-write cloning (`cp -cR`)** for heavy ignored directories (`node_modules`, `.env`, `.env.local`, `.envrc`, or custom `.pi-worktree.json` `{ "clone": [...], "setup": "..." }`).
  - **Automatic Spotlight exclusion:** writes `.metadata_never_index` and `.noindex` inside `~/.pi-worktrees`.
  - **Worktree session bar + force-discard cleanup:** sessions inside `~/.pi-worktrees/` show their branch, dirty indicator, and a **Remove worktree** button (with 1-click **Discard changes & remove** when dirty).
  - Real git + APFS integration tests (`33/33` unit + `1/1` page test passing, `0` `tsc` errors).

## [0.8.1]

### Improved

- **Cross-project `@` session mentions in `rgbkrk.composer`** (`plugins/composer/suggestions.tsx`): passes `purpose="open"` for `SessionMention` so Pi Roam's native `SessionSource` searches across all projects (`RolePlaces` under `PI_WORKSPACE`) instead of only sibling sessions in the current folder, while excluding the active session itself.

## [0.8.0]

### Added

- **`rgbkrk.ghost-author` ("Ghost Author") migrated into `pi-plugins`** (`plugins/ghost-author/`):
  - Directly imports `getRichComposer`, `RichComposerEvent`, and `RichComposerHandle` from `plugins/composer/bridge.ts` (zero duplicated bridge types).
  - Prompt corpus (`~/.pi-ghost-author/corpus.sqlite`) and completion logs (`~/.pi-ghost-author/completions.jsonl`) remain strictly local and gitignored.
  - Added `plugins/ghost-author/test/composer-bridge.test.ts` covering the `RichComposerHandle` FIM + ghost-text bridge integration (`31/31` unit tests + `1/1` page test passing, `0` `tsc` errors).

## [0.7.5]

### Fixed

- **Nested sidebar thread indentation inside project folders** (`plugins/threads/`): measure the parent session row's computed text inset (`--thread-indent`) so nested thread subtrees align cleanly beneath parent sessions at any folder depth.
- **Pi Roam `1.12.0` alignment:** updated `peerDependencies["@earendil-works/pi-roam"]` to `^1.12.0`, switched `test:page` to `@earendil-works/pi-roam/v1/testing/register`, and updated `SelectionAnnotator` page test for the Wordgard inline composer (`25/25` unit + `1/1` page test passing).

## [0.7.4]

### Added

- **Sidebar thread nesting** (`plugins/threads/`): added `ThreadsStore.listAll()` and `ThreadsSidebarNester` (`pageHold`) so loose top-level `Thread: …` rows are hidden from the flat sidebar list and active threads render as an indented `1px`-hairline-guided subtree directly beneath their parent session row (with live `working` amber / `unread` violet dots). Clicking any nested thread navigates to its parent session and opens that thread's side pane side-by-side.

## [0.7.3]

### Fixed

- **`rgbkrk.threads` on New Session screens:** guard `ThreadLauncher` before calling `useSessionAgent` when `where.session` is `undefined`, eliminating `ChordError: params/workspace: missing` in server logs.

## [0.7.2]

### Improved

- **Wordgard rich editor in inline popovers** (`plugins/shared/MiniWordgardEditor.tsx`, `mini-wordgard.module.css`): replaced plain `<TextArea>` inputs in both **`Add to chat`** and **`Start thread`** with a compact Wordgard rich-text editor (Markdown formatting, inline/fenced code, undo/redo, `Enter` to submit, `Esc` to cancel, zero browser resize handles).
- **Threads inherit parent model & thinking level** (`plugins/threads/web.tsx`): reads the parent session's active model (`useSessionAgent(..., ["model", "settings", "main"])`) and passes it into `SessionWorkspace` creation instead of falling back to workspace defaults.
- **Simpler Start thread popover:** removed the context-mode dropdown so starting a thread is simply a fork with an annotation.

## [0.7.1]

### Improved

- **Unified nteract-style floating selection toolbar** (`plugins/shared/selection-bar.ts`, `SelectionToolbar.tsx`, `selection-bar.module.css`): combined `rgbkrk.add-to-chat` and `rgbkrk.threads` into ONE crisp `6px`-framed, `1px`-hairline-divided floating toolbar above selected text (eliminating overlapping pills), exposed via `globalThis[Symbol.for("rgbkrk.selection-bar.v1")]` so other plugins (like `personas`) can register actions into the exact same bar.

## [0.7.0]

### Added

- **`rgbkrk.threads` ("Threads"):** user-dispatched parallel agent conversations (`plugins/threads/`):
  - Select text in any assistant response → **Start thread** (positioned right beside **Add to chat**), or run **`⌘K` → Threads: Start thread from latest response**.
  - Choose context inheritance (`Selected excerpt`, `Originating response`, `Recent turns`, or `No context`), write a prompt, and launch an independent `SessionWorkspace` in the parent session's Project.
  - Opens immediately in a dockable side pane (`ThreadPane`, `tabs: "each"`) with full native `<Transcript>` + `<SessionComposer>` (independent model picker, Stop button, tools, Rich Composer), **Send to parent draft** (inserts selected text or latest answer into the parent composer without auto-sending), and **Archive / Restore**.
  - Persistent SQLite store (`~/.pi-threads/threads.sqlite`) + live discovery strip below the parent composer showing `working` (amber dot) and `unread` (violet dot) states (`25/25` tests passing, `0 tsc errors`).

## [0.6.3]

### Fixed

- Synced explicit Pi Roam `html[data-color-scheme="dark"|"light"]` preference (alongside OS `prefers-color-scheme`) across `elanor-suite/suite.module.css`, `composer/composer.module.css`, and `voice/voice.module.css` so **Elanor Elements**, syntax highlighting, and voice indicators adapt immediately when Pi Roam's theme is switched independently of macOS.

## [0.6.2]

### Fixed

- Fixed dark-mode inline code contrast in `rgbkrk.theme` and `rgbkrk.elanor-suite`: set `--semantic-color-text-code: #e4e4e7` on `#27272a` (`#3f3f46` border) in dark mode and `#24292e` on `#f4f4f5` in light mode, and scoped `--rgbkrk-input-bg`/`--rgbkrk-code-bg` cleanly inside the Elanor Elements preview pane.

## [0.6.1]

### Fixed & Improved

- **TypeScript 100% green (`npx tsc -p .` → 0 errors across all plugins):** migrated `ObjectSelf` → `Self`, guarded optional `list.definition?.` / `ref.authorize?.`, replaced internal `Pos.Plot.pos` with public `.before`/`.after`, fixed `ChipSemantic`, mutable `JsonValue` chip subjects, and `annotator.test.tsx`.
- **Voice lifecycle & audio engine (`rgbkrk.voice`):** wired `process.once("exit")` cleanup and `readline` teardown for `voice -q serve` (verified with a new dispose-and-restart test), and migrated browser mic capture from deprecated `createScriptProcessor` to `AudioWorkletNode` with automatic fallback.
- **Full nteract + shadcn Pi Roam visual revamp (`rgbkrk.theme`):** elevated `plugins/theme/theme.module.css` to style Pi Roam's sidebar rail, pane tab bar, split dividers, transcript & composer chrome, code containers, popovers, menus, dialogs, and tabular monospace metadata with full light/dark parity respecting both OS preference and Pi Roam's explicit `data-color-scheme` / `Theme` setting.

## [0.6.0]

### Added

- **`rgbkrk.theme` ("shadcn / nteract Theme"):** global Pi Roam theme plugin (`plugins/theme/`) applying neutral charcoal primary controls, crisp `1px` bordered inputs, and refined soft purple secondary accents across the entire Pi Roam UI (with complete light/dark mode parity and clean toggle-off teardown).

### Improved (from Design & Engineering Audits)

- Completed dark-mode `-active`, `-ghost-active`, checkbox, and link token parity across `rgbkrk.theme` and `rgbkrk.elanor-suite` (removed Cream tab, fixed disabled secondary/tertiary button fill, removed hardcoded `#ddd6fe` border).
- Added dark-mode contrast overrides (`#f87171`) for recording/error indicators in `rgbkrk.voice`.
- Flattened `page-annotate` quick-look items into hairline-divided rows and tightened `9999px` pill badges in `add-to-chat` and `composer` to crisp `4px–5px` shadcn tags.
- Revoked per-message preview `blob:` object URLs on composer clear/send to prevent blob leaks in long sessions.

## [0.5.4]

### Added

- Exposed caret-split `prefix` and `suffix` on `RichComposerHandle` (`getTextState` and `change` events) to support true Fill-In-The-Middle (FIM) mid-text ghost completions.

## [0.5.3]

### Refined

- Tuned `shadcn / nteract` secondary controls in `rgbkrk.elanor-suite` to a refined soft violet/plum (`#f5f3ff` fill, `#ddd6fe` hairline border, `#5b21b6` ink in light mode; `#2e1f47` / `#ddd6fe` in dark mode).

## [0.5.2]

### Refined

- Overrode Elanor's `-information` button/text tokens (`--semantic-color-text-information`, `--semantic-color-background-fill-secondary-information`, `--semantic-color-background-fill-ghost-information-hover`) and clean disabled opacity in `rgbkrk.elanor-suite` so Secondary, Tertiary, Disabled, and Meter controls render in crisp shadcn/nteract neutral charcoal & cream instead of Elanor's default blue.

## [0.5.1]

### Added

- Live skin switcher in **Elanor Elements** (`Elanor` | `shadcn / nteract` | `nteract Cream`) overriding Elanor's `--semantic-*` tokens with nteract's classic charcoal `#262626` / crisp `1px` bordered shadcn inputs and warm editorial cream `#F5F2EC` / `#955F3B` palette (defaulting to `shadcn / nteract`).

## [0.5.0]

### Added

- **`rgbkrk.elanor-suite` ("Elanor Elements"):** dockable session side pane (`+` menu or `⌘K` → **Open Elanor Elements Suite**) showcasing `@earendil-works/elanor-react` primitives across 8 scrollable sections (Typography, Buttons, Inputs & Toggles, Data & Tables, Chips & Markers, Notices & Disclosures, Code & Skeletons, Semantic Color Tokens) built for live exploration and Page Annotate feedback.

## [0.4.6]

### Fixed

- Styled `<wg-placeholder>` properly under CSP and hid `"Message Pi…"` whenever inline ghost text (`[data-wg-ghost]`) is shown in an empty composer.

## [0.4.5]

### Added

- **Contextual `rgbkrk.add-to-chat`:** selecting lines inside a code block or tool-call output card now automatically captures language, 1-indexed line range (`L12-16`), tool name, and file path, displays a context badge in the inline composer, and expands as a fenced code block with metadata for the agent.
- **Generic ghost-text & event bridge in `rgbkrk.composer`:** added `ghostTextField` + `Widget` inline ghost-text decoration (`Tab` to accept) and `subscribe` (`change`, `send`, `ghost-accept`) on `RichComposerHandle` so external plugins (like `rgbkrk.ghost-author`) can provide inline completions cleanly.

## [0.4.4]

### Improved

- **Draggable & resizable Crop tool in `rgbkrk.page-annotate`:** stays on the Crop tool after drawing a region (instead of auto-switching to Box), lets you grab the middle of the crop to reposition it (clamped to the viewport), grab any of the 4 corner handles to resize it, or drag outside to draw a fresh crop region.

## [0.4.3]

### Fixed

- Instructed both the `rgbkrk.composer` prompt refiner and `rgbkrk.voice` polish pass never to introduce em-dashes (`—`) or en-dashes (`–`), keeping natural casual punctuation (commas, periods, parentheses).

## [0.4.2]

### Added

- Animated blue-violet shimmer glow (`[data-wg-refining]`) directly over the exact text range being tightened while `⌘⇧R` / ✨ is in flight, transitioning straight into the green word-diff flash once the refined text lands.

## [0.4.1]

### Fixed

- Fixed crash when typing `@` (`undefined is not an object (evaluating 'e.rank')`): `suggestions.tsx` had called `groupOrder(entry.group)` instead of `groupRank(entry.group)`.
- Fixed `OrderedList` type check in `schema.ts` (`node.type === OrderedList` rather than `OrderedList.type`) and updated `tsconfig.json` `include` to cover `plugins/**/*.ts` and `plugins/**/*.tsx`.

## [0.4.0]

### Added

- **`@` mention & `/` slash command autocomplete in `rgbkrk.composer`** (`plugins/composer/trigger-match.ts`, `plugins/composer/suggestions.tsx`):
  - Full trigger matching (`word-start`, `start`, `line-start`, `anywhere`, `spaces`, full-width characters, suppressed inside `CodeBlock` and inline `Code` marks).
  - Consumes Pi Roam's native `ComposerParts` (`slot: "suggestions"`) and `MentionTypes` sources (files, people, agents, sessions, workspaces, models, things, `/compact`, skills, prompt templates) with keyboard navigation (`↑`/`↓`, `Enter`, `Tab` folder drill-down, `Esc`).
- **Prompt Refiner / "Tighten this" (`⌘⇧R` + ✨ button)** (`plugins/composer/contract.ts`, `plugins/composer/server.ts`, `plugins/composer/web.tsx`):
  - Selection-aware tightening (refines the selected passage, or the active draft/paragraph when nothing is selected) via Pi Roam's configured `ModelProvider`s (`ComposerRefineModel` preference in **Settings → Preferences → Rich Composer**, defaulting to **Inkling 2 Mini**).
  - Atomically splices the tightened text into Wordgard with the word-level green git-diff flash and full `⌘Z` undo support.
- Added deep test suites (`plugins/composer/test/trigger-match.test.ts`, `plugins/composer/test/refiner.test.ts`); `tsc -p .` (0 errors) and `npm test` (20/20 across 7 suites) passing.

## [0.3.18]

### Changed

- Updated `@earendil-works/pi-roam` in `devDependencies` from unpublished `1.10.0` to `^1.12.0` (latest on npm), keeping `peerDependencies` at `^1.10.0` so plugins install cleanly on both older and `1.12.0` Pi Roam machines.
- Verified `tsc -p .` (0 errors) and all 11 unit/DOM/voice tests pass against `@earendil-works/pi-roam@1.12.0`.

## [0.3.17]

### Fixed

- Replaced ProseMirror-style `pos.plot(d)` / `pos.start(d)` / `pos.end(d)` calls with Wordgard's actual `pos.parentAt(d)` (`{ node, pos }`) API in `schema.ts` and `web.tsx`, plus `hasLineBreakBetween` for `LineBreak` leaves — fixing `ArrowDown` exiting a `CodeBlock` and ```` ```lang ```` + `Enter`/`Shift+Enter`/`Space` fence conversion.

## [0.3.16]

### Fixed

- Updated the ```` ```lang ```` + Space input rule in `schema.ts` to also append a trailing `Paragraph` when at the end of the document.
- Added an `ArrowDown` keybinding in `web.tsx` that exits the last line of a `CodeBlock` (or a trailing gap cursor) directly into a real editable `Paragraph` below it instead of landing on Wordgard's horizontal gap cursor.

## [0.3.15]

### Fixed

- Appended a trailing empty `Paragraph` when converting a fence at the end of the document into a `CodeBlock` so you can always click or arrow down below a code block to keep typing.
- Handled gap-cursor (`depth === 0`) insertions in `insertValue` by wrapping inline text and mention/annotation chips in a `Paragraph` so `page-annotate`, `add-to-chat`, and pasted images never fail below a trailing block.

## [0.3.14]

### Fixed

- Fixed Wordgard tag type comparisons (`LineBreak.type`, `Paragraph.type`, `CodeBlock.type`, `Blockquote.type`, `BulletList.type`, `OrderedList.type`, `ListItem.type`) and mark value reads (`mark.value` for `CodeBlockLanguage` and `Link`), restoring `Shift+Enter` newlines, fenced code blocks, lists, and blockquotes on Send (verified in `schema.test.ts`).
- Enabled opening a syntax-highlighted `CodeBlock` with ```` ```ts ```` + `Enter` or `Shift+Enter` (as well as Space), and exiting cleanly into a fresh paragraph below when typing ```` ``` ```` + `Enter` inside a `CodeBlock`.

## [0.3.13]

### Fixed

- Cleared stored marks (`marks: Mark.none`) after inline Markdown input rules (`**bold**`, `*italic*`, `` `code` ``, `~~strike~~`) so typing immediately continues in plain text instead of staying trapped inside the mark.
- Guarded inline code input rule with `(?<!`)` so triple backticks (```` ```ts ```` + Space) create a syntax-highlighted `CodeBlock` via `InputRule.textblockType` instead of misfiring as inline code.
- Allowed `Enter` inside a `CodeBlock` to insert newlines (and `⌘Enter` to send from anywhere).

## [0.3.12]

### Added

- Inline Markdown input rules in `rgbkrk.composer`: typing `**bold**`, `*italic*`, `` `code` ``, `~~strike~~`, and ```` ```lang ```` + Space formats inline immediately as you type.
- Code-block syntax highlighting via `wordgard/highlight-code` + `codeBlockLanguage()` (TypeScript, JavaScript, Python, Rust, Go, Shell, JSON, HTML, CSS, SQL, YAML) with CSP-safe dark/light token colors in `composer.module.css`.
- Capped `.editorHost` max height (`min(260px, 34dvh)`) with smooth contained scrolling (`overscroll-behavior: contain`).

## [0.3.11]

### Fixed

- Fixed `HandedSendRunner` reading `main.main` (instead of `main.conversation`) from `useMainConversation(session)` and passing `feed.held` to `useAction`, so New Session (`StartComposer`) first messages actually submit to the newly created session.

## [0.3.10]

### Fixed

- Implemented `handOver` + `pageHold(HandedSendHold)` in `rgbkrk.composer` so sending a first prompt from a New Session (`StartComposer`) screen delivers the message to the newly created session instead of opening a blank "Start of conversation" screen.

### Added

- Automatic `localStorage` draft persistence (`doc.toJSON()` / `schema.nodeFromJSON()`) per draft key in `rgbkrk.composer`, preserving rich formatting, dictated spans, and mention chips across plugin reloads, refreshes, and session switches.

## [0.3.9]

### Fixed

- Stripped identical prefix and suffix tokens before running LCS in `diffChangedRanges` so long recordings (200+ words) diff in <1ms and flash only the exact newly edited words instead of falling back to the entire paragraph.
- Used `env.openBinaryReader` in `plugins/page-annotate/worker.ts` so unified Page Annotate chips actually embed the PNG screenshot image block right alongside the numbered notes inside the single `<mention>`.

## [0.3.8]

### Added

- **Word-level git-diff polish flash:** `diffChangedRanges` computes an LCS word diff between rough Whisper text and polished text so only the changed/added words flash in a soft green diff wash (`1.1s`) inside the Wordgard composer (tested in `plugins/composer/test/schema.test.ts`).
- **Unified Page Annotate chip:** `rgbkrk.page-annotate` now uploads the annotated screenshot silently via `rich.uploadFile` and bundles `{ machine, path }` right into `PageAnnotationsSubject`, producing **one** chip in the composer whose hover card previews both the annotated screenshot thumbnail and numbered notes together, and whose worker expander delivers both the image and callouts in a single `<mention>` block.

## [0.3.7]

### Added

- Floating hover preview card above inline composer chips: hovering any attached image chip shows a thumbnail preview of the image, hovering an `add-to-chat` chip shows the quoted passage and note, and hovering a `page-annotate` chip lists the numbered UI notes.

## [0.3.6]

### Fixed

- Rendered mention, annotation, and file chips using Wordgard's `Shape.Structure` (`Elt.mk("span", attrs, [label])`) instead of an ignored `content` field so chips display full readable labels (`✎`, `❝`, `📎`, `@`) instead of empty blips (verified in `editor-mount.test.ts`).
- Increased `.editorHost` / `wg-content` minimum height to ~2+ lines (`54px`) for a roomier composer box.

## [0.3.5]

### Fixed

- Fixed `doc.slice(...).textContent()` crash (in Wordgard 0.8, `doc.slice()` returns a `Token[]` array) with a clean `textBetween(doc, from, to)` helper — restoring `page-annotate`, `add-to-chat`, and file chip insertions when text is already in the composer.
- Set `inclusive: false` on `DictatedMark` so manual typing after a dictated span immediately returns to plain unformatted text.

### Changed

- Replaced the solid blue background on `[data-wg-dictated]` with a subtle dotted underline while keeping the crisp 720ms `[data-wg-polished]` shimmer when rolling/final polish settles.

## [0.3.4]

### Fixed

- Fixed file & image uploads (`attach.upload(file, progress, signal)` + `ans.kind === "landed"`), restoring pasted images, `+` file attach, drag-and-drop, and `rgbkrk.page-annotate` screenshot attachments in the Wordgard composer.

### Added

- Added `link()` (`[text](href)`) and `strikethrough()` (`~~text~~`) marks to the Wordgard composer schema and Markdown serializer.

## [0.3.3]

### Fixed

- Served Wordgard's base structural CSS (`wg-scroller`, `wg-content` with `white-space: pre-wrap`, `wg-cursor-layer`, `wg-cursor`, `.wg-placeholder`) directly from `composer.module.css` so spaces and cursor rendering work under Pi Roam's `style-src 'self'` CSP (which blocks `style-mod`'s inline `<style>` injection).

## [0.3.2]

### Fixed

- Fixed `Decoration.Range.empty` (undefined in Wordgard 0.8.0) → `Decoration.Range.none`, which caused the `r.empty` crash on editor mount.
- Fixed Wordgard unmount teardown (`wg.destroy()` → `wg.dom.remove()`).

### Added

- Real DOM mount test (`plugins/composer/test/editor-mount.test.ts`) verifying `Wordgard.create`, `[data-wg-dictated]`, atomic range splicing, `[data-wg-polished]` shimmer decorations, `docToSendParts`, and clean teardown.

## [0.3.1]

### Fixed

- Wrapped `WordgardComposer` in Elanor's headless `<Composer.Root>` context provider so any third-party `ComposerParts` control calling `Composer.useActions()` or `Composer.useStatus()` works without throwing.
- Fixed Wordgard `0.8.0` runtime APIs (`Leaf.Type.define` + `.of()`, `Leaf.text()`, `Mark.none`, `.isInSet()`, `plot.content`, `doc.slice().textContent()`) and added unit tests in `plugins/composer/test/schema.test.ts`.

## [0.3.0]

### Added

- **`rgbkrk.composer`** (`plugins/composer/`): Wordgard (`0.8.0`) rich text composer replacing Pi Roam's `Composer` token with Markdown blocks (bold, italic, inline code, code blocks, lists, blockquotes), inline mention/annotation/file chips, editable dictated spans (`[data-wg-dictated]`) that serialize to `<transcript>…</transcript>` on Send, and atomic `ChangeSet` range splices with exact-span polish shimmer (`[data-wg-polished]`).
- Connected `rgbkrk.voice` and `rgbkrk.page-annotate` to the Wordgard composer bridge (`plugins/composer/bridge.ts`) with clean fallback to the built-in Elanor composer when `rgbkrk.composer` is toggled off.

## [0.2.10]

### Changed

- Wrapped editable dictated text in `<transcript>…</transcript>` automatically (no extra toggle in the recording bar) so models recognize voice-dictated spans while every word stays directly editable.
- Broadened the polish prompt to use recent conversation context for semantic/homophone disambiguation as well as spelling.
- Made the composer settle wobble + outline pulse noticeably clearer (520ms, unclipped outline) when rolling and final polish passes land.

## [0.2.9]

### Added

- Rolling sentence-boundary polish during longer dictations (`VoiceDaemon.checkpoint`): once ≥15s of unpolished speech hits a sentence boundary (or at a 25s cap), the server polishes that segment with conversation + prior-segment continuity context, swaps it smoothly into the composer with the settle wobble, and leaves only the final few seconds to polish on Stop.

## [0.2.8]

### Added

- Conversation-aware polishing: passes the last 2 messages in the active conversation as vocabulary context so project/repo/symbol names spell accurately without hardcoded word lists.
- Subtle 420ms settle wobble + soft glow on the composer field when the polish pass lands (inspired by nteract Pages).

## [0.2.7]

### Changed

- Inserted polished dictation back as plain editable text in the composer instead of folding it into a chip (while keeping existing transcript chips in history rendering cleanly).
- Made recording & polish bypass-friendly: hitting Send mid-recording automatically stops and discards the buffer; hitting Send or editing the draft while Polishing… is in flight never undoes or overwrites your text.

## [0.2.6]

### Fixed

- Fixed `SessionModels` lookup (`{ workspace: PI_WORKSPACE, agents: "new" }`) so LLM audio+transcript polishing runs cleanly.

### Changed

- Removed extra controls from the live recording bar (now purely timer + waveform + Esc/Stop) and moved the polish model selector into Pi Roam Preferences (**Voice → Dictation polish model**).
- Replaced raw `<transcript>…</transcript>` text in the composer with a dedicated **`rgbkrk.voice.transcript`** mention chip (`[🎙️ …]`) with hover preview, click-to-read quick-look dialog, and `<transcript>` worker expansion for agents.

## [0.2.5]

### Fixed

- Moved full-recording PCM buffering to the server (`sessionId` on `transcribe` + `finish` / `discard`) and capped streamed chunks at 10s (~426 KB base64) so recordings over ~22 seconds never exceed Chord's 1 MiB WebSocket frame limit.
- Switched RPC calls to `action.overlap` so `finish` never silently returns `busy` while a chunk settles.

### Added

- `<transcript>` toggle in the recording bar (on by default, persisted in `localStorage`) to wrap dictated spans in `<transcript>…</transcript>` so models recognize voice-dictated text.

## [0.2.4]

### Fixed

- Resolved `baseUrl` and `api` from `ModelDefinitions` (fixing Kilo Gateway and built-in providers whose `authorize()` returns auth headers only) and added native Gemini `generateContent` audio support.
- Bound `self.registry(...)` and `thingAs(...)` synchronously inside `host.serve`'s factory (`createPolisher`) instead of inside the `polish` method handler.
- Clarified the recording bar selector as **Polish on stop:** and surfaced polish errors in the UI instead of silently skipping.

## [0.2.3]

### Added

- Optional LLM audio + transcript polish pass on Stop (`VoiceDaemon.polish`), authorizing directly through Pi Roam's configured model providers (e.g. Kilo Gateway) with zero hardcoded keys.
- Live polish model selector in the waveform bar: **Gemini 2.5 Flash Lite (audio)**, **Inkling Small (audio)**, **Inkling 2 Mini (text)**, or **Whisper only** (remembered in `localStorage`).

## [0.2.2]

### Added

- 2-pass dictation cleanup: filters `<350ms` breath blips and short-chunk Whisper silence hallucinations during live streaming, then runs a single full-audio Whisper pass on Stop and replaces the rough streamed chunks in-place via composer undo steps (preserving existing text and chips).

## [0.2.1]

### Added

- Warm `voice serve` JSON-RPC `"transcribe"` support with automatic fallback to `voice transcribe`.
- Pause-chunked live streaming dictation with adaptive noise-floor VAD and pre-roll.
- Live scrolling 32-bar audio waveform strip in the composer's `below` slot with speech/pause coloring and Esc/Stop controls.
- Cached `MediaStream` reuse across dictations to avoid repeated WKWebView microphone prompts.

## [0.2.0]

### Added

- `rgbkrk.voice` — Local voice dictation (Whisper STT) in the session composer and **Read aloud** (Kokoro TTS) under assistant messages via `rgbkrk/voice` (`v0.6+`).

## [0.1.0]

### Added

- `rgbkrk.add-to-chat` — Text-selection floating **Add to chat** button, inline composer, and structured annotation mention chip.
- `rgbkrk.page-annotate` — Live in-app screenshot annotation overlay with Box, Arrow, Pin, Draw, and Crop tools, instant comment focus, retina PNG capture, and structured notes mention chip.
