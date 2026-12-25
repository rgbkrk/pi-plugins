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
