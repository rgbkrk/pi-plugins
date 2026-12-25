# Voice (`rgbkrk.voice`)

Local voice dictation (Whisper STT) and read-aloud (Kokoro TTS) for Pi Roam, backed by your local [`rgbkrk/voice`](https://github.com/rgbkrk/voice) `voiced` daemon (`~/.voice/daemon.sock`).

- **Dictate:** Click the microphone button in the session composer (or `⌘K` → **Dictate (Voice)**) to record from your browser's mic (works on desktop and phone), transcribe via Whisper on `voiced`, and insert the transcript right into the composer (`Esc` cancels recording).
- **Read aloud:** Click the speaker icon under any assistant message to send it to Kokoro TTS on `voiced`.
- **Auto-start:** If `voiced` isn't already running, the Pi Roam server facet launches it detached automatically on first use.
