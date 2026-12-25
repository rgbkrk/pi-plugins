## [0.1.0]

### Added

- Composer microphone button and `⌘K` **Dictate (Voice)** command: captures 16 kHz mono PCM from the browser mic and streams it to `voiced` (`stream_transcribe` / Whisper STT).
- **Read aloud** button under assistant messages (`AnswerFoot`) backed by `voiced` Kokoro TTS (`speak`).
- Automatic detached launch of `voiced` if `~/.voice/daemon.sock` is not yet listening.
