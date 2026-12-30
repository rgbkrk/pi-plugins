# Pi Plugins (`rgbkrk/pi-plugins`)

A collection of quality-of-life plugins for [Pi Roam](https://pi.dev).

## Included plugins

- **`rgbkrk.add-to-chat`** (`plugins/add-to-chat/`) — Select any text in an assistant message to show a floating **Add to chat** button and inline composer; submitting adds the quote and your reply as a structured annotation chip in the session composer.
- **`rgbkrk.page-annotate`** (`plugins/page-annotate/`) — Click the **Annotate page** icon in the composer controls (or `⌘K` → **Annotate page**) to overlay a live annotation canvas over Pi Roam. Rapid-fire place boxes, arrows, pins, or freehand marks, type comments directly, and attach an annotated retina PNG screenshot + structured notes to the session composer.
- **`rgbkrk.voice`** (`plugins/voice/`) — Local voice dictation (Whisper STT) in the session composer and **Read aloud** (Kokoro TTS) under assistant messages via your local `rgbkrk/voice` `voiced` daemon.
- **`rgbkrk.composer`** (`plugins/composer/`) — Wordgard-powered rich text composer replacing Pi Roam's default composer with Markdown blocks, inline mention/annotation chips, editable `<transcript>` spans, and atomic range splices with exact-span polish shimmer.
- **`rgbkrk.elanor-suite`** (`plugins/elanor-suite/`) — Live, dockable **Elanor Elements** side pane showcasing `@earendil-works/elanor-react` primitives and semantic tokens so you can inspect and annotate components directly with Page Annotate.
- **`rgbkrk.theme`** (`plugins/theme/`) — Global **shadcn / nteract Theme** applying neutral charcoal primary controls, crisp `1px` bordered inputs, and refined soft purple secondary accents across Pi Roam.
- **`rgbkrk.threads`** (`plugins/threads/`) — User-dispatched parallel agent **Threads**: select text in any assistant answer (or run `⌘K` → **Threads: Start thread**) to launch an independent linked session in a dockable side pane with chosen context inheritance, live working/unread status, and one-click **Send to parent draft**.
- **`rgbkrk.ghost-author`** (`plugins/ghost-author/`) — Personalized inline **Ghost Author** completions inside `rgbkrk.composer` (`Tab` to accept, FIM prefix+suffix, dual-lane compacted transcript context, local-only SQLite + FTS5 prompt corpus at `~/.pi-ghost-author/corpus.sqlite`, and dockable **Ghost Author Inspector** side pane).
- **`rgbkrk.worktrees`** (`plugins/worktrees/`) — Fast git **Worktrees** for Pi Roam: hover **`+`** on Project folders in the sidebar straight to New Session, **`New worktree`** toggle on the New Session screen (auto-disabled for non-git folders) with macOS APFS copy-on-write cloning (`cp -cR`) + optional per-repo `.pi-worktree.json`, automatic Spotlight exclusion (`~/.pi-worktrees/.metadata_never_index`), and one-click discard/remove cleanup bar in worktree sessions.
- **`rgbkrk.fork-edit`** (`plugins/fork-edit/`) — **Fork & Edit** session history: right-click any session (or `⌘K` → **Fork & Edit**) to inspect and edit prior user/assistant messages and `thinking` blocks, optionally rewind to an earlier turn, and launch a clean forked session carrying over the same model and folder/worktree without touching the original session.

## Install

On any Pi Roam instance, open **Plugins → Add plugin** (or run `pi-roam plugin install`) and use:

```text
git:github.com/rgbkrk/pi-plugins
```

Each plugin appears individually on the Plugins page with its own on/off toggle.
