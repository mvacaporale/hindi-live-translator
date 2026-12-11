# hindi-live-translator

Live English↔Hindi caption panel for teaching over a cast screen. See README.md.

## Stack
- Vite + TypeScript, no framework. `@google/genai` in the browser for Gemini Live.
- `src/translator.ts` (mic → 16 kHz PCM worklet → two Live Translate sessions, target `hi` and `en`;
  both are swapped for fresh ones every `ROTATE_MS` at a pause, because long sessions get slow and inaccurate (a replaced session drains for `DRAIN_MS`: no audio, its late words still used; a lane opened after the refresh was asked for is kept); a lane that sends no words for `STALL_VOICE_MS` of mic voice is swapped at once (Live Translate silently stalls); a lane whose recent words are another language or a loop (`offTrack`, e.g. Hindi heard as Vietnamese; the `languageCodes` hint isn't honored) is swapped too, throttled by `OFFTRACK_WAIT_MS`; `retryNow()` (on `online` / back on screen) cuts reconnect waits short;
  every `start()`/`stop()` bumps a run number and each async step (connect, reconnect, refresh, revive) checks `gone(run)`, so a step that finishes after a stop or a restart (mic change) closes what it opened instead of landing in the new run;
  a line ends after `SILENCE_MS` of quiet judged by the transcripts and the mic level (capped by `HOLD_MS`); class Wi-Fi is flaky, so every connect has a timeout and is retried, and the panel only stops after `GIVE_UP_MS` without a connection: never make a single failed request stop it; only our own JSON error answers count as "won't fix itself" (`refused` in `src/http.ts`), a host crash page is retried),
  while paused/held (push to talk released, panel speaking) sessions get silence, not an end of stream, for `QUIET_FEED_MS` (ending the stream at each release broke the next press),
  the mic opens through `openMic` (a saved mic that is gone falls back to the default one; never let a stale `settings.device` stop Start),
  `src/transcript.ts` (pure reducer: session events → caption entries; the lane that answers decides
  the speaker, unless `isEcho` says it only repeated or misheard its own target language; add a test from the usage log for every new mishearing pattern), `src/romanize.ts` (Devanagari → casual Latin), `src/main.ts` (UI, settings, pop-out),
  `src/demo.ts` (`?demo` scripted lesson).
- `server/liveConfig.ts` is each lane's Live setup, locked into its token and sent by the client (keep them identical). It also owns the `Lane` type (`hi` | `en`) that `src/` re-uses, and `MODELS` (`fast` = `gemini-4-live-translate`, default; `previous` = the 3.5 preview; Settings → Translator, sent as `x-model`; `server/token.ts` falls back to `previous` if Gemini 4 is refused).
- Gemini voice: `src/nativeVoice.ts` plays the Hindi lane's own Live audio (translator `onSpeech`), so no ElevenLabs round trip. "After each line" buffers a line's audio, plays it when `speakNew` sees the finished English line and drops the rest at the hi lane's turn (`cut`); "While I talk" plays as it arrives and holds only the en lane (`translator.holdLane`). The mic hold is released by a wall-clock timer, never by the audio clock alone.
- `server/speak.ts` + `api/speak.ts` proxy ElevenLabs TTS for spoken Hindi (and English, `lang: 'en'`); `src/speaker.ts` queues it and holds the mic while speaking; a line's audio is prefetched on a short pause (`EARLY_MS`, translator `onPause`) and used only if the finished line is the same text, and each spoken line logs a `voice` timing event. Every wait in the speaker needs a way out (`STALL_MS`), or a stuck line freezes translation too; the mic is held only once a line's audio has arrived, and one failed line is skipped (three in a row turn the voice off). Voice presets (soft/warm/clear/custom/satyam; custom = the user's cloned voice, satyam = his friend's) live in `VOICE_STYLES`; soft is the default because the kids asked for a softer voice.
- `android/`: Kotlin WebView wrapper of the live site (mic grant, autoplay, screen on); `android.yml` builds it, publishes `android-v<run>` releases from `main` and runs an emulator mic check on PRs. Keep web changes working at phone width (~412 px portrait).
- Usage log: `src/usage.ts` (`UsageLog` queue saved in localStorage, sent every 15 s; `LaneTracker` records each lane's raw heard/said + timing) → `POST /api/log` → `server/usage.ts` → Neon table `usage_events` when `DATABASE_URL` is set (503 otherwise; the client keeps the queue). `GET /api/usage?days=N` exports events + per-session summary. Tapping a finished caption flags it (`flag` event). Never send audio; logging must never break captions (swallow every failure). Use this data when working on accuracy or speed.
- Type box: `server/translate.ts` + `api/translate.ts` (Gemini text call, English → spoken Hindi) → a `typed` event in `src/transcript.ts` (a finished "You" line) → `speaker.say` directly, so typed lines are spoken even with the voice setting off (`speakNew` skips them so they aren't said twice).
- Presentation mode: `src/present.ts` (`DECKS`, bundled files in `public/decks/`) shows a deck in a same-origin iframe beside or below the captions (`.stage` in `index.html`); slide keys pressed on the captions side are forwarded into the deck. The `#splitter` divider resizes the captions (drag, double-click resets, arrows when focused); the share is saved per layout (`splitSide`/`splitBelow`, clamped by `clampSplit`) and applied as `--cap-w`/`--cap-h` on `.stage`, so the pop-out isn't affected. Treat deck HTML as content: don't edit a user's deck to fit the app.
- Phone remote: `server/remote.ts` + `api/remote.ts` (rooms by 4-digit code in Neon, long-polled because Vercel functions can't hold sockets; memory store on the Vite dev server), `server/remoteCode.ts` (what the browser shares with it, kept apart so the Neon driver stays out of the bundle), `src/remote.ts` (`RemoteHost` on the laptop, `RemoteClient` on the phone). The laptop stays the one that listens, speaks and casts; the phone only sends commands (`Command`) and shows the laptop's `HostState`. A new command type needs `cleanCmd`, `runRemoteCmd` in `src/main.ts` and a phone button.
- Listening phone: `src/listener.ts`. A joined phone can say one side aloud (`settings.hear`; QR/link `?join=<code>&hear=hi#p=<passcode>`): `ListenerFeed` picks new lines of its side from `HostState.lines`/`sid`/`ahead`; on the laptop `ListenerLink` tracks the phone's side (`listener` beats) and holds the mic while it speaks (`speaking` cmds). `saysHere(who)` in `src/main.ts` decides what this device speaks (`speakLines` hi/en/both; a listening phone takes its side and this device says the other). `/api/speak` takes `lang` (`hi`|`en`).
- Tap to record: `src/recorder.ts` (`ClipRecorder`, WAV) → `server/clip.ts` + `api/clip.ts` (Gemini audio → `{who, src, tr}`, `lang` from the button) → a `clip` event in `src/transcript.ts`. Mic mode `rec` (no live sessions) shows a हिंदी and an English button (`.recbtn`); a joined phone records in its `hear` language and sends `clip`/`recording` commands. Clip lines are always said, on the device that says their side.
- `server/token.ts` mints ephemeral tokens; served by `api/token.ts` (Vercel) and the Vite dev middleware.

## Commands
```bash
npm install
npm test      # vitest: listening phone, transcript, translate endpoint, romanizer, token/speak/usage/remote endpoints, phone remote, speaker (fake audio element), translator (fake Gemini SDK), usage log, presentation decks
npm run build
npm run dev   # needs .env with GEMINI_API_KEY and APP_PASSCODE
```

## Conventions
- Never put the Gemini or ElevenLabs key in client code; the browser only gets ephemeral tokens and audio.
- Defaults in `src/main.ts` `DEFAULTS` are Michaelangelo's picks (side panel, M, light, always
  listening, romanized on, original on). Text size must stay a one-tap control in the top bar (the **Aa** button cycles S/M/L). The top bar must fit one row at 360 px wide.
- UI changes: check `/?demo` in a headless browser at side (420×760), bottom (1280×250) and card sizes.
- Captions are labelled by language ("English → हिंदी", "हिंदी → English"), never "You"/"Class": Michaelangelo's rule is that the language decides how a line is treated, not who spoke.
- Keep `translate="no"` + `<meta name="google" content="notranslate">` in `index.html`: phones set to Hindi otherwise auto-translate the English captions and UI.
- Export only what another file or a test imports.
- Deploy = merge to `main` (Vercel Git-connected). Keep README.md current.
