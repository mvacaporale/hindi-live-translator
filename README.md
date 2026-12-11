# Live Translate (English ↔ हिंदी)

A caption panel for teaching Hindi-speaking kids while casting your screen. It listens to the room,
and every time someone speaks it shows the translation in large type: your English in Hindi
(indigo), the kids' Hindi in English (marigold), with romanized Hindi and the original words
underneath. When the newest line is too tall for the panel, the panel keeps its translation in view
rather than scrolling to the small text under it.

## How it works

- **Gemini 4 Live Translate** (`gemini-4-live-translate`, Google's drop-in successor to
  `gemini-3.5-live-translate-preview`: about twice as quick to start translating, better at
  ignoring its own voice) does speech recognition and translation in one streaming session.
  Settings → Listening → **Translator** switches back to Gemini 3.5; if Gemini refuses a Gemini 4
  token, `/api/token` falls back to 3.5 by itself and the usage log gets a `model_fallback` event.
- Each Live Translate session has one target language, so the panel runs **two sessions on the same
  mic audio**: one into Hindi, one into English, with `echoTargetLanguage` off. When you speak
  English, only the Hindi session answers; when a kid speaks Hindi, only the English session
  answers. That is how the panel knows who spoke (`src/transcript.ts`). Captions use the transcripts; the
  Hindi session's spoken audio is the **Gemini** voice (below).
- Live Translate streams without reliable turn ends, so a caption line ends after a 1.1 s pause
  (`SILENCE_MS` in `src/translator.ts`) or at a sentence end once a translation passes 280
  characters (`SPLIT_CHARS` in `src/transcript.ts`). The pause is checked against the mic level
  too: while the mic still hears a voice the line stays open, for up to 4 s without new words
  (`HOLD_MS`), so a transcript that stalls mid-sentence doesn't cut the speaker in two.
- Hindi sometimes comes back in Latin letters ("aap kya kar rahe ho"). The into-Hindi lane's
  "translation" of that just spells the same words in Devanagari, so it's treated as an echo, and
  the into-English lane's translation of romanized Hindi counts as a real Hindi line.
- Input transcription is hinted to English and Hindi (`languageCodes`), but Live Translate doesn't
  reliably honor it (Google documents no source-language setting for it): a Pixel 6 log from
  2026-12-10 had the class's Hindi heard as Vietnamese and Chinese for minutes. So the panel
  guards against it itself (next two points and "Echoes are ignored").
- **A lane hearing the wrong language, or looping, is restarted.** Once a session settles on the
  wrong language it tends to stay there, and it can get stuck repeating one phrase ("Thế thì vậy",
  "So that's it" for a minute). When a lane's last ~300 heard characters are mostly neither Hindi
  nor plain English (accented Latin such as Vietnamese, or another script), or a handful of words
  over and over, that lane is swapped for a fresh session (`offTrack` in `src/transcript.ts`,
  logged as `offtrack`). Not more than once per 20 s (`OFFTRACK_WAIT_MS`), doubling to 2 min while
  fresh sessions get it wrong too. Indian scripts are never "the wrong language". Captions show a repeated run of sentences at most twice
  (`unloop`).
- The browser never sees the API key. `POST /api/token` (headers `x-passcode`, and `x-lane`: `hi` or
  `en`) mints a single-use ephemeral token per session (`server/token.ts`). Each token locks that
  lane's full setup (`server/liveConfig.ts`), target language included: with only the model locked,
  Gemini ignored the client's target language and translated everything into English. It runs as a Vercel function
  (`api/token.ts`) when deployed and inside the Vite dev server locally.
- **Lines are labelled by language, not by speaker.** An English line is headed "English → हिंदी"
  and a Hindi line "हिंदी → English", whoever said it (Michaelangelo's rule: English is treated as
  the teacher, Hindi as the class, and the panel never claims to know who spoke). In the code and
  the usage log `who: 't'` means an English line and `'s'` a Hindi line.
- Romanized Hindi is done locally by a rule-based transliterator (`src/romanize.ts`), so it is
  casual spelling ("Sabse bada grah kaun sa hai?"), not a standard.
- **Reconnecting.** Sessions that drop (or get a `goAway`) reconnect on their own with a fresh
  token. Opening a session is given 12 s (`OPEN_TIMEOUT_MS`), then tried again with a short wait,
  so a hung or failed request ("Failed to fetch" on class Wi-Fi) doesn't stop the panel. It only
  stops and shows Start again when a lane can't be opened for 2 minutes (`GIVE_UP_MS`), when
  sessions drop more than 12 times in a minute, or when the first connect after Start fails for
  30 s. A wrong passcode is not retried. When the phone comes back online or the app comes back
  on screen (a backgrounded app's timers run slow), a waiting retry runs at once and a connect
  hanging for over 4 s is abandoned for a fresh one; the 2-minute clock restarts then. Android
  freezes the app when it is off screen (even switching apps to paste a log), so after more than
  3 s away both sessions are also swapped for fresh ones at the next pause.
- **Sessions are refreshed every 3 minutes.** A Live session remembers all the audio it has heard,
  and translation gets slower and less accurate as that grows. So both lanes are swapped for new
  sessions every 3 minutes (`ROTATE_MS` in `src/translator.ts`): the replacements are connected
  first and the swap waits for a pause between lines, so nothing is missed and the status never
  leaves "Listening". If new sessions can't be opened, the current ones carry on and it tries
  again 30 s later. A replaced session isn't closed at once: it gets no more audio, but its last words
  (Live Translate can send them a few seconds after the pause) still count for 3 s (`DRAIN_MS`).
  A lane that reconnected after the refresh was asked for is already fresh and is kept.
- **Mic choice.** A mic picked in Settings that is gone (a Bluetooth headset that disconnected, or
  Android giving the mic a new id) doesn't stop Start: the default mic is used and Settings goes back
  to Default mic (`openMic` in `src/translator.ts`, logged as `mic_fallback`). Mic errors are shown
  in plain words on the start screen.
- **Start screen after a restart.** If the page starts over within 2 minutes of Start (Android
  restarting the app, or a crash), the start screen says so and logs `restarted`. The start screen
  has **Settings and usage log**, so the mic and Copy latest sessions are reachable even when
  listening won't start. The usage queue is saved to the phone at once for key events, so the log
  keeps what led up to a crash.
- **Pausing and push to talk.** When the mic stops sending (pause, push to talk let go, the panel
  speaking), the sessions get silence in its place, as in normal listening between sentences, for up
  to a minute (`QUIET_FEED_MS`); only then the end of the audio stream, and the next press swaps both
  sessions for fresh ones. Ending the stream at every release left sessions answering only part of
  the next press, or nothing (push to talk logs, 2026-12-11). When audio starts again, half a second
  of silence goes first. A session that has had no audio gets nothing, not even silence.
- **A lane that goes quiet is restarted.** Live Translate sometimes stops sending anything while
  its session stays open (no error, no close; Google Translate's live mode does the same, often
  within a minute). Both lanes always send back what they heard, so once the mic has heard 6 s of
  voice (`STALL_VOICE_MS`) and a lane has sent no words at all, that lane alone is swapped for a
  fresh session, without leaving "Listening". If the new one is quiet too (music, not speech), the
  wait doubles each time, up to a minute, and resets once words come back.

- **Echoes are ignored.** Even with `echoTargetLanguage` off, a lane sometimes repeats words that
  are already in its target language (Hindi heard by the into-Hindi lane comes back as Hindi). The
  caption logic judges the source language by script and drops a lane's output when it matches the
  lane's own target, so the other lane's real translation claims the line. Each lane is judged by
  what it heard itself since its last line end, so a late answer after the other lane already took
  the words (English heard as Russian, translated back to English) is dropped too, not shown as a
  second line with no source. The into-Hindi lane also mishears the class's Hindi as Spanish and
  "translates" it as if you had spoken; its line is dropped when a fair part of what it heard was
  Hindi, or when the into-English lane heard Hindi over the same stretch and is translating it.
  When the lanes disagree like that, the line goes to the class. A "You" line also needs the
  into-Hindi lane to have heard mostly Latin letters without accents: Hindi heard as Japanese is
  dropped, and Hindi heard as Vietnamese or Spanish becomes a Hindi line (into-English lane's
  translation), since his English is heard as English. Hindi written in another Indian script
  (Gujarati letters, seen 2026-12-10) counts as Hindi too; before, the into-English lane's real
  translation of it was dropped and the panel showed nothing.
- **Updates.** Settings → **Reload app** reloads the app (and the Mac app) to pick up a new
  deploy. The app checks for a new version every 5 minutes and when its window gets focus; when one
  is out, the gear gets a red dot and the button reads "Update ready: reload".
- **New chat.** The speech-bubble button in the top bar clears the captions, starts a new session in
  the usage log, and swaps both Live sessions for fresh ones at the next pause (unless they opened
  in the last 15 s, e.g. New chat right after Start or a reconnect: those are kept).
- **Spoken Hindi (optional).** The speaker button in the top bar (or the setting "Speak Hindi
  translations aloud") reads each finished Hindi caption aloud through ElevenLabs, one at a time
  (`src/speaker.ts`, `POST /api/speak` in `server/speak.ts`, model `eleven_flash_v2_5` with
  `language_code: "hi"`). The mic stops sending audio while it speaks (not while the audio is
  still being fetched) so the panel doesn't translate its own voice. Audio streams from ElevenLabs (`/stream` endpoint) and starts playing
  as the first chunk arrives (MediaSource), and the next line's audio is requested while the current
  one plays. To start sooner after a line ends, the line's audio is already requested once it has
  been quiet for 0.4 s (`EARLY_MS` in `src/translator.ts`, `Speaker.prefetch`); the line still ends
  after the usual pause and nothing is said before then. If more words come, that audio is thrown
  away and fetched again (a little extra ElevenLabs credit). While the voice is on, the panel calls
  `GET /api/speak` every 4 minutes so the function is warm and already connected to ElevenLabs
  (free: no key, no text). Because the mic waits for the voice, a line whose audio doesn't arrive or stops
  advancing for 8 s (`STALL_MS` in `src/speaker.ts`) is given up on: that line is skipped with a
  note in the status bar and listening carries on. After three failures in a row the voice turns
  itself off. Off by default; it never reads out lines from
  before you turned it on.
  Settings has a **Voice** choice (`VOICE_STYLES` in `server/speak.ts`): **Soft** (default; calm
  female voice, high stability, slightly slower, no speaker boost), **Warm** (calm voice, a bit
  faster), **Custom** (the cloned voice `iqMokyb1H60iIJ0NoSfi`, an ElevenLabs Instant Voice Clone), **Satyam** (a friend's voice, `m7eAJqWZ5ELoA8qyQxVw`) and **Clear** (`ELEVENLABS_VOICE_ID` or the default voice, brighter, normal speed), plus a
  volume slider and a **Test voice** button. A preset voice your account can't use falls back to the
  default voice with the same gentle settings.
  **Gemini** (`src/nativeVoice.ts`) plays the Hindi session's own audio instead: Live Translate
  streams it with the transcript anyway, so there is no second request and nothing to wait for
  (on Gemini 4 the voice mirrors the speaker's own). Its timing is a switch: **After each line**
  (default) keeps a line's audio until the line ends as an English line and plays it at once, the
  mic held as usual, and drops audio for lines the captions drop; **While I talk** (experimental)
  plays it as it arrives, like an interpreter, and only the into-English session stops listening
  meanwhile (`holdLane`), so it relies on the mic's echo cancellation to keep the voice out of your
  captions. Typed lines and Test voice still use ElevenLabs (Soft).

- **Type English, hear it in Hindi.** The box under the captions (toggle it with the keyboard
  button in the top bar) takes English you type; Enter or the arrow sends it to `POST /api/translate`
  (`server/translate.ts`), a plain Gemini text call on API `v1beta` (tries `GEMINI_TEXT_MODEL` or
  `gemini-3.8-flash`, then `gemini-2.5-flash`, then `gemini-flash-latest`, with minimal thinking, and remembers
  the one that answers) told to use simple spoken Hindi for
  children. The Hindi appears as a "Typed → हिंदी" caption and is always read aloud in the chosen
  voice, even when "Speak Hindi aloud" is off (the mic pauses while it speaks, as usual). Lines you
  are speaking keep captioning while you type.

## Using it in class

1. Open the site in Chrome on the laptop you cast from, enter the passcode once (it is remembered),
   and press **Start listening**. Allow the mic.
2. Put the window beside your slides, or press the **pop-out** button: it opens a small window that
   stays on top of everything (Chrome's Document Picture-in-Picture), so it shows on the cast. The
   button is hidden where pop-out isn't supported (phones, the Android app).
3. The top bar is one row: a status pill on the left and the buttons in one tray on the right: **Aa** (one tap cycles the text size S → M → L), speaker, keyboard (shows or hides the type box),
   screen (presentation mode, below), pause/play (or the `P` key), new chat and the gear. The status says "Hearing English" or "Hearing
   Hindi" (in that side's colour) while a line is live, and the dot's ring follows the mic level.
   Settings is grouped into **Display** (layout, light/dark, romanized Hindi, showing the original),
   **Listening** (always listening or push-to-talk, mic choice) and **Voice** (its options appear
   once spoken Hindi is on), and **Presentation**.
4. **Presenting slides at the same time.** The screen button in the top bar (or Settings →
   Presentation) shows an HTML slide deck in the same window, with the captions still running
   on the **right** of it (a third of the width, the default), on the **left**, or **below** it (a
   two-line strip); pick in Settings → Presentation → Captions. The choice holds on a phone too
   (portrait or landscape): the top bar wraps onto two rows when the panel is narrow. In a small box the deck is laid out at least 960×600 and scaled down to fit (`deckScale`), so slides aren't cut off.
   Drag the divider between the slides and the captions (mouse or finger) to make the captions
   wider or narrower (taller or shorter when below); the size is remembered in this browser, separately for
   beside and below. Double-click the divider to go back to the default; with it focused, the arrow keys move it.
   Both sides keep a minimum (captions 250 px, slides a quarter of the screen).
   While presenting, the Display layout setting is ignored. Arrow keys, Page Up/Down and
   presentation clickers turn the slides even when the captions side has focus (they are passed on
   to the deck); Space is passed on too, except in push-to-talk mode, where it stays push to talk,
   even inside the deck. `P` still pauses.
   - Bundled decks live in `public/decks/` and are listed in `DECKS` in `src/present.ts` (the first,
     "My Life in America", is the default; "AI से पढ़ाई कैसे करें?" is the other). The bundled copy of My Life in America opens
     straight on slide 1 (his ask: slides only, no sorter page or Exit back to it). To add one, drop the `.html` file there and add a line.
   - **Open an HTML file…** loads any self-contained deck (one `.html` with its own CSS/JS) from
     the computer or phone. It is kept in this browser (localStorage, so a few MB at most) until
     you open another, and appears in the Slides list as "Your file: …".
   - The deck runs same-origin in an iframe, so only open decks you trust. The iframe is not
     allowed to go full screen, so a deck's own Present button shows its slides inside its pane and
     the captions stay visible.
5. **Phone remote.** Your phone can control the laptop while the laptop keeps listening and
   casting. On the laptop: Settings → Second phone → **Let another phone join**; it shows a 4-digit
   code (kept in that browser; **New code** makes another). On the phone (the Android app or any
   browser): **Join from another phone** on the start screen, **Remote only**, passcode, the code, **Connect**.
   The phone remembers it and opens straight into the remote next time (**Leave** goes back).
   The remote has big **Back / Next** buttons for the slides (only while the laptop is presenting),
   **Pause / Resume listening**, **Voice on / off**, a type box (the laptop translates the English
   and says it in Hindi, as if typed there), and shows the laptop's status and newest caption.
   While a phone is connected the laptop's status pill shows a small phone. The laptop still has
   to press **Start listening** itself (mic and audio need a tap there).
   - How it talks: `/api/remote` (`server/remote.ts`, header `x-passcode`). Vercel functions can't
     keep a socket open, so both sides long-poll: the laptop `GET ?role=host&code=…&after=<id>`
     waits up to 20 s for the phone's commands, the phone `GET ?role=remote&code=…&v=<version>`
     waits for a newer laptop state; `POST { code, cmd }` / `POST { code, state }` send. A tap
     reaches the laptop in about a third of a second. Rooms live in the usage log's Neon database
     (tables `remote_rooms`, `remote_cmds`, created on first use), so it needs `DATABASE_URL`;
     `npm run dev` keeps rooms in memory instead. A command for a code no laptop is polling is
     refused (404), not queued, so a slide never jumps later. Both sides retry through Wi-Fi drops.
6. **Tap to record** (Settings → Listening → Mic: **Tap to record**). No live listening: the
   bottom bar has a **हिंदी** and an **English** button. Tap one, speak, tap it again (or stop at
   60 s): the clip goes to `POST /api/clip` (`server/clip.ts`; 16 kHz mono WAV from
   `src/recorder.ts`, base64, with `lang` from the button), Gemini (same Flash models as the type
   box) transcribes and translates it, and it becomes a finished caption that is always said aloud,
   like a typed line, on the device that says that side. With a second phone joined (next point),
   each device keeps only its own language's button. Recording pauses the live mic in the other
   modes, and a phone's recording pauses the main device's mic (same setting as below).
7. **A second phone says one side aloud and records it (listening phone).** So the Hindi and the English can play
   on different devices: a kid's phone says the Hindi translations of your English, and your
   device says the English translations of the kids' Hindi. Your device stays the only one that
   listens and translates; the other phone only receives finished lines and speaks them
   (`src/listener.ts`).
   - Join: on your device, Settings → Second phone → **Let another phone join** shows a QR code.
     Scanning it opens `/?join=<code>&hear=hi#p=<passcode>` (the passcode is in the `#` part, so it
     never reaches a server log; the page removes it from the address bar), straight into saying
     the Hindi. **Share link** sends the same link. Or on that phone: **Join from another phone**,
     pick हिंदी / English / Remote only, passcode, code. The chip next to **Leave** switches later.
     A listening phone hides the remote buttons, shows the last lines in its own language, has one
     record button in its language (its clip goes to the main device as a `clip` command and into
     the captions), and keeps its screen on (Android freezes a page that is off screen). A link
     opened without a tap first shows **Tap to turn on the sound** (autoplay rules).
   - Voice on your device: Settings → Voice → **Speak translations aloud**, **Say** हिंदी (default,
     as before) / English / Both. While a phone says one side, your device says the other side,
     whatever **Say** is set to, so nothing is said twice; lines typed in the box go to a Hindi
     phone too. English is spoken by the same ElevenLabs voice with `language_code: "en"` (the
     `lang` field of `POST /api/speak`).
   - The laptop's state carries the last 4 finished lines with ids (`lines`, plus `sid`, which
     changes on reload and New chat when ids start again) and the paused line (`ahead`), so the
     phone prefetches its speech like the laptop does. The phone checks in every 15 s
     (`{ do: 'listener', lane }`; gone after 45 s) and says when it starts and stops speaking
     (`{ do: 'speaking', on }`). In a test with two headless browsers, a line reached the phone's
     speech request ~0.25 s after the laptop published it (in-memory rooms; Neon adds a little).
   - **Pause my mic while the phone speaks** (on by default): the phone's voice is in the room,
     so your mic shuts when a line of the phone's side ends, until the phone says it finished (4 s
     if it never starts, 30 s at most). Turn it off if that phone uses headphones.

The kids are in the room, so everything comes through one mic. A mic that picks up the room well
(a conference or boundary mic) will help the kids' side most. Settings are saved in the browser.

Try it without a mic or key at `/?demo`, which plays a scripted lesson through the same caption code.
Add `?debug` to log every Gemini message to the browser console when something looks wrong.

## Usage log (for improving accuracy)

So accuracy and speed can be studied later, the panel keeps a usage log (`src/usage.ts`,
`server/usage.ts`). **No audio is ever sent or stored**, only text and timings:

- `start` (layout, mic mode, voice, build, browser) and `mic` (the mic's name), `end` when the page closes
- `lane`: what each Gemini lane heard and said for each line, before the caption logic picks a
  winner (so echoes and speech that never got translated show up), with `firstSaidMs` (first heard
  words → first translated words) and `ms` (line length)
- `line`: each finished caption as shown (`who` `t` = an English line, `s` = a Hindi line; `src`, `tr`)
- `status`, `connect` (lane, ms to connect), `drop` (close code/reason), `retry` (a failed connect attempt; the message says whether the `token` or the `session` step hung), `retry_now`, `hidden`/`visible` (app off/on screen; `awayMs`), `connect_late` (a connect that answered after it was given up on; closed unused), `offline`/`online`, `offtrack` (a lane restarted for the wrong language or a loop; `why`, last heard words), `offtrack_failed`, `refresh`, `refresh_failed`, `stall` (a lane restarted for going quiet; lane, ms of voice), `stall_failed`, `voice_error`, `model_fallback` (Gemini 4 refused, using 3.5), `voice` with `engine: 'gemini'` (Gemini voice: `mode`, `audioMs`, `lagMs` from the line's first words to its sound), `voice` (per ElevenLabs line: `soundMs` from the line ending to the
  first sound, `readyMs` until the audio arrived, `early` if it was fetched before the line ended,
  `queued` if it waited behind another line)
- `flag`: a line you marked wrong. **Tap any finished caption** to open "Mark this line as wrong":
  pick Translation / Misheard / Wrong speaker and optionally type what it should have said. The line
  shows ⚑ afterwards.

Events queue in the browser (saved in localStorage, so offline time and a missing database lose
nothing), and go to `POST /api/log` every 15 s. They are stored in a private Postgres table
`usage_events (sid, t, kind, data jsonb)` when the Vercel project has `DATABASE_URL`; the table
is created on first use. Without `DATABASE_URL` the endpoint answers 503 and the panel keeps the
events and retries every 5 minutes. **Settings → Usage log** turns it off (which also drops
anything not yet sent; demo mode never logs).

**Connect the database (once):** Vercel → the project → Storage → Create Database → Neon
(Postgres) → connect it to the project (it adds `DATABASE_URL`), then redeploy.

**View it:** Settings → Usage log → **Download last 30 days** (or **Copy latest sessions**, for the Android app, which can't save downloads: only the newest sessions that fit in ~20 KB (`recentForPaste`), because a chat cuts off a longer paste) saves a JSON file with a summary per
session (minutes, lines by you/class, median time to first translated words, reconnects, errors,
lines marked wrong) and every event. Before a database is connected it saves what is still waiting in that
browser instead (`"source": "browser"`), so nothing is stuck there. `GET /api/usage?days=N` (header `x-passcode`) returns the
same. Or query it in the Neon console, e.g.
`select data->>'src', data->>'tr', data->>'note' from usage_events where kind = 'flag' order by t desc;`

## Run locally

```bash
npm install
cp .env.example .env   # fill in GEMINI_API_KEY and APP_PASSCODE
npm run dev            # http://localhost:5173
npm test               # unit tests (transcript, romanizer, token, speak, usage and remote endpoints, speaker, translator, usage log, phone remote, listening phone)
npm run build          # typecheck + production build
```

## Deploy

Live at <https://hindi-live-translator-mauve.vercel.app> (try `/?demo` without a passcode).
Vercel, Git-connected, production branch `main` (merge = deploy). Project env vars:
`GEMINI_API_KEY` (AI Studio key) and `APP_PASSCODE`; for the usage log and the phone remote `DATABASE_URL` (Neon, see above); for spoken translations also `ELEVENLABS_API_KEY`
and optionally `ELEVENLABS_VOICE_ID` (used by the **Clear** voice; defaults to the premade voice `21m00Tcm4TlvDq8ikWAM`)
and `ELEVENLABS_MODEL` (defaults to `eleven_flash_v2_5`). CI (`.github/workflows/ci.yml`) runs the
tests and build on every PR.

## Android app

`android/` is a small app that opens the live site full screen, so it updates with every deploy
like the Mac app. It adds what a phone browser tab lacks: the mic is granted to the page through
Android's own permission prompt, spoken Hindi plays without a tap, and the screen stays on while
it is open. The phone volume buttons control the spoken Hindi.

**Install:** on the phone, sign in to GitHub in the browser and open
<https://github.com/mvacaporale/hindi-live-translator/releases/latest/download/live-translate.apk>,
then open the download and allow installs from your browser when asked. A new APK (only needed when
`android/` changes) installs over the old one: every build is signed with the committed
`android/app/debug.keystore`.

CI (`.github/workflows/android.yml`) builds the APK when `android/` changes and, on `main`,
publishes it as release `android-v<run>`. On PRs it also runs `android/scripts/emulator-check.sh`
on an emulator (mic granted through the real dialog, portrait screenshots in the
`android-screens` artifact). Cloud sessions have no Android SDK, so CI is how the app gets built;
on a Mac with Android Studio, `cd android && ./gradlew assembleDebug`.

## Cost

Both sessions receive all audio, so a class hour is billed twice for input. Roughly $2–4 per hour
at preview pricing (check current Gemini pricing).
