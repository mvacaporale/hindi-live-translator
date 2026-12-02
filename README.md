# Live Translate (English ↔ हिंदी)

A caption panel for teaching Hindi-speaking kids while casting your screen. It listens to the room,
and every time someone speaks it shows the translation in large type: your English in Hindi
(indigo), the kids' Hindi in English (marigold), with romanized Hindi and the original words
underneath.

## How it works

- **Gemini 3.5 Live Translate** (`gemini-3.5-live-translate-preview`) does speech recognition and
  translation in one streaming session.
- Each Live Translate session has one target language, so the panel runs **two sessions on the same
  mic audio**: one into Hindi, one into English, with `echoTargetLanguage` off. When you speak
  English, only the Hindi session answers; when a kid speaks Hindi, only the English session
  answers. That is how the panel knows who spoke (`src/transcript.ts`). The spoken audio the model
  returns is ignored; only the transcripts are used.
- Live Translate streams without reliable turn ends, so a caption line ends after a 1.1 s pause
  (`SILENCE_MS` in `src/translator.ts`) or at a sentence end once a translation passes 160
  characters (`SPLIT_CHARS` in `src/transcript.ts`).
- Input transcription is hinted to English and Hindi (`languageCodes`), which stops stray
  detections such as Vietnamese.
- The browser never sees the API key. `POST /api/token` (headers `x-passcode`, and `x-lane`: `hi` or
  `en`) mints a single-use ephemeral token per session (`server/token.ts`). Each token locks that
  lane's full setup (`server/liveConfig.ts`), target language included: with only the model locked,
  Gemini ignored the client's target language and translated everything into English. It runs as a Vercel function
  (`api/token.ts`) when deployed and inside the Vite dev server locally.
- Romanized Hindi is done locally by a rule-based transliterator (`src/romanize.ts`), so it is
  casual spelling ("Sabse bada grah kaun sa hai?"), not a standard.
- Sessions that drop (or get a `goAway`) reconnect on their own with a fresh token; after 5 drops
  in a minute the panel stops and shows the error.

- **Echoes are ignored.** Even with `echoTargetLanguage` off, a lane sometimes repeats words that
  are already in its target language (Hindi heard by the into-Hindi lane comes back as Hindi). The
  caption logic judges the source language by script and drops a lane's output when it matches the
  lane's own target, so the other lane's real translation claims the line.
- **Spoken Hindi (optional).** The speaker button in the top bar (or the setting "Speak Hindi
  translations aloud") reads each finished Hindi caption aloud through ElevenLabs, one at a time
  (`src/speaker.ts`, `POST /api/speak` in `server/speak.ts`, model `eleven_flash_v2_5` with
  `language_code: "hi"`). The mic stops sending audio while it speaks so the panel doesn't
  translate its own voice. Off by default; it never reads out lines from before you turned it on.

## Using it in class

1. Open the site in Chrome on the laptop you cast from, enter the passcode once (it is remembered),
   and press **Start listening**. Allow the mic.
2. Put the window beside your slides, or press the **pop-out** button: it opens a small window that
   stays on top of everything (Chrome's Document Picture-in-Picture), so it shows on the cast.
3. **S / M / L** in the top bar changes the text size at any time. **Pause** (or the `P` key) stops
   listening. The gear has layout (side panel, bottom captions, card), light/dark, push-to-talk
   (hold Space or the on-screen button), romanized Hindi, showing the original, and mic choice.

The kids are in the room, so everything comes through one mic. A mic that picks up the room well
(a conference or boundary mic) will help the kids' side most. Settings are saved in the browser.

Try it without a mic or key at `/?demo`, which plays a scripted lesson through the same caption code.
Add `?debug` to log every Gemini message to the browser console when something looks wrong.

## Mac app (floats over everything)

Chrome's pop-out window only reliably stays on top of Chrome. `desktop/` is a small Electron app
that opens the live site in a window kept above every app and every desktop (Space), including
full-screen slides, so it follows you around the laptop and shows on the cast. It loads the
deployed site, so merges to `main` reach it without reinstalling. The window remembers its size and
position. View → Keep on Top (Cmd+Shift+T) turns floating off, and the browser pop-out button is
hidden inside the app.

Install on the Mac (Apple Silicon):

```bash
cd desktop
npm install
npm run install-app      # builds "Live Translate.app" and copies it to /Applications
```

The first launch asks for the mic. The app is unsigned, so if you take the zip from the "Desktop
app" Actions run instead of building it yourself, run `xattr -cr "/Applications/Live Translate.app"`
before opening it. CI (`.github/workflows/desktop.yml`) packages the app on a macOS runner whenever
`desktop/` changes, smoke-tests it (`--smoke` opens the site in the floating window and quits), and
uploads the zip.

## Run locally

```bash
npm install
cp .env.example .env   # fill in GEMINI_API_KEY and APP_PASSCODE
npm run dev            # http://localhost:5173
npm test               # unit tests (transcript, romanizer, token endpoint)
npm run build          # typecheck + production build
```

## Deploy

Live at <https://hindi-live-translator-mauve.vercel.app> (try `/?demo` without a passcode).
Vercel, Git-connected, production branch `main` (merge = deploy). Project env vars:
`GEMINI_API_KEY` (AI Studio key) and `APP_PASSCODE`; for spoken Hindi also `ELEVENLABS_API_KEY`
and optionally `ELEVENLABS_VOICE_ID` (defaults to the premade voice `21m00Tcm4TlvDq8ikWAM`; pick a
Hindi-native voice from the ElevenLabs voice library for better pronunciation). CI (`.github/workflows/ci.yml`) runs the
tests and build on every PR.

## Cost

Both sessions receive all audio, so a class hour is billed twice for input. Roughly $2–4 per hour
at preview pricing (check current Gemini pricing).
