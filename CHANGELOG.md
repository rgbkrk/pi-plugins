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
