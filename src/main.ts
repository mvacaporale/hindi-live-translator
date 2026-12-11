import './styles.css';
import { startDemo } from './demo';
import { romanize } from './romanize';
import { initialState, liveEntry, reduce, visibleEntries, type Entry, type Lane, type TranscriptEvent } from './transcript';
import { Speaker } from './speaker';
import { NativeVoice, type NativeMode } from './nativeVoice';
import { Translator, type Status } from './translator';
import { FLUSH_MS, LaneTracker, recentForPaste, UsageLog } from './usage';
import { DECKS, clampSplit, deckScale, deckSource, isSlideKey, type DeckFile } from './present';
import { summarize } from '../server/usageSummary';
import { RemoteClient, RemoteHost, type ClientView, type Command, type HostState } from './remote';
import { isCode, isHear, newCode, LISTENER_BEAT_MS, MAX_CLIP_SECONDS } from '../server/remoteCode';
import { ListenerFeed, ListenerLink, lineLang, type Hear } from './listener';
import { ClipRecorder, toBase64 } from './recorder';
import qrcode from 'qrcode-generator';
import { refused } from './http';

// ---- settings (defaults are the picks from the mockup) ----
interface Settings {
  layout: 'side' | 'bottom' | 'card';
  size: 's' | 'm' | 'l';
  theme: 'light' | 'dark';
  mic: 'auto' | 'ptt' | 'rec'; // rec: no live listening, tap a language to record a line (src/recorder.ts)
  rom: boolean;
  speak: boolean; // read Hindi translations aloud (ElevenLabs)
  // ElevenLabs presets in server/speak.ts, or 'gemini': Live Translate's own Hindi audio (src/nativeVoice.ts)
  voiceStyle: 'soft' | 'warm' | 'clear' | 'custom' | 'satyam' | 'gemini';
  geminiTiming: NativeMode; // the Gemini voice speaks after each line, or while you talk
  model: 'fast' | 'previous'; // Gemini 4 Live Translate, or the 3.5 preview used before (server/liveConfig.ts)
  volume: number;
  orig: boolean;
  device: string;
  log: boolean; // save a usage log (captions, timings, errors; never audio) to improve accuracy
  type: boolean; // show the "type in English, speak it in Hindi" box
  present: boolean; // presentation mode: a slide deck beside or below the captions
  deck: string; // a DECKS id, or 'file' for the user's own HTML file
  presentLayout: 'beside' | 'left' | 'below'; // beside = captions right of the slides, left = captions left
  splitSide: number; // captions' share of the width beside the slides, dragged with the divider (0 = default third)
  splitBelow: number; // captions' share of the height below the slides (0 = default)
  remote: boolean; // let a phone control this laptop (phone remote, src/remote.ts)
  speakLines: Hear | 'both'; // which translations this device says aloud (when no listening phone takes a side)
  holdForPhone: boolean; // keep the mic shut while a listening phone speaks (src/listener.ts)
  hear: Hear | 'off'; // on a joined phone: which side of the translation it says aloud
}
const DEFAULTS: Settings = { layout: 'side', size: 'm', theme: 'light', mic: 'auto', rom: true, orig: true, device: '', speak: false, voiceStyle: 'soft', geminiTiming: 'line', model: 'fast', volume: 0.8, log: true, type: true, present: false, deck: DECKS[0].id, presentLayout: 'beside', splitSide: 0, splitBelow: 0, remote: false, speakLines: 'hi', holdForPhone: true, hear: 'hi' };
const KEY = 'hlt-settings';
const PASS = 'hlt-pass';

function load(): Settings {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private window */ } }
const getPass = () => { try { return localStorage.getItem(PASS) || ''; } catch { return ''; } };
const setPass = (v: string) => { try { v ? localStorage.setItem(PASS, v) : localStorage.removeItem(PASS); } catch { /* ignore */ } };

const settings = load();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const app = $('app'), feed = $('feed'), stage = $('stage');
const demo = new URLSearchParams(location.search).has('demo');

// On narrow screens (a phone in portrait) the caption panel uses its compact side layout.
const narrow = matchMedia('(max-width: 760px)');
narrow.addEventListener('change', () => applySettings());

function applySettings() {
  // While presenting, the caption layout follows where the captions sit next to the slides.
  const below = settings.present && settings.presentLayout === 'below';
  const layout = !settings.present ? settings.layout : below && !narrow.matches ? 'bottom' : 'side';
  Object.assign(app.dataset, { layout, size: settings.size, theme: settings.theme, mic: settings.mic });
  stage.classList.toggle('presenting', settings.present);
  stage.dataset.pl = settings.present ? settings.presentLayout : 'beside';
  applySplit();
  $('deckWrap').hidden = !settings.present;
  if (settings.present) loadDeck();
  $('presentBtn').setAttribute('aria-pressed', String(settings.present));
  $<HTMLInputElement>('present').checked = settings.present;
  app.classList.toggle('present-on', settings.present);
  $<HTMLSelectElement>('deckPick').value = settings.deck === 'file' && !deckFile ? DECKS[0].id : settings.deck;
  app.classList.toggle('rom-on', settings.rom);
  app.classList.toggle('orig-on', settings.orig);
  $('sizeLetter').textContent = settings.size.toUpperCase();
  app.classList.toggle('speak-on', settings.speak);
  app.classList.toggle('type-on', settings.type);
  $('typeBtn').setAttribute('aria-pressed', String(settings.type));
  document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
    const k = seg.dataset.key as keyof Settings;
    seg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === settings[k])));
  });
  $<HTMLInputElement>('rom').checked = settings.rom;
  $<HTMLInputElement>('speak').checked = settings.speak;
  $('voice').setAttribute('aria-pressed', String(settings.speak));
  $<HTMLInputElement>('orig').checked = settings.orig;
  $<HTMLInputElement>('log').checked = settings.log;
  if (demo) usage.enabled = false; // a demo never logs, and never clears a real session's queue
  else usage.setEnabled(settings.log);
  $<HTMLInputElement>('volume').value = String(settings.volume);
  speaker.volume = settings.volume;
  nativeVoice.volume = settings.volume;
  nativeVoice.mode = settings.geminiTiming;
  app.classList.toggle('gemini-voice', settings.voiceStyle === 'gemini');
  $<HTMLInputElement>('remoteOn').checked = settings.remote;
  $<HTMLInputElement>('holdForPhone').checked = settings.holdForPhone;
  $('go').textContent = settings.mic === 'rec' ? 'Start' : 'Start listening';
  app.classList.toggle('remote-host', settings.remote);
  document.body.style.background = settings.theme === 'dark' ? '#11131c' : '#fff';
  save();
  publishRemote();
}

// ---- usage log (see src/usage.ts and server/usage.ts) ----
const usage = new UsageLog(async (events) => {
  const r = await fetch('/api/log', {
    method: 'POST',
    headers: { 'x-passcode': getPass(), 'content-type': 'application/json' },
    body: JSON.stringify({ events }),
  });
  return r.ok ? 'ok' : r.status === 503 ? 'nodb' : r.status === 400 ? 'drop' : 'later';
});
const log = (kind: string, data: Record<string, unknown> = {}) => { try { usage.add(kind, data); } catch { /* never break captions */ } };
const tracker = new LaneTracker((rec) => log('lane', { ...rec }));
let loggedUpTo = 0; // id of the last finished caption already logged
function logLines() {
  for (const e of state.entries) {
    if (e.id > loggedUpTo) log('line', { id: e.id, who: e.who, src: e.src, tr: e.tr, ...(e.typed ? { typed: true } : {}), ...(e.clip ? { clip: true } : {}) });
  }
  loggedUpTo = state.entries[state.entries.length - 1]?.id ?? loggedUpTo;
}
setInterval(() => { void usage.flush(); }, FLUSH_MS);
window.addEventListener('pagehide', () => { if (usage.session) log('end'); usage.save(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { usage.save(); void usage.flush(); } });

// ---- captions ----
let state = initialState();
let frame = 0;
const flagged = new Set<number>();
function emit(ev: TranscriptEvent) {
  try { tracker.on(ev); } catch { /* ignore */ }
  const lastBefore = state.entries[state.entries.length - 1]?.id;
  state = reduce(state, ev);
  if (ev.type === 'clear') { loggedUpTo = 0; spokenUpTo = 0; clears++; }
  else logLines();
  if (ev.type === 'clear' || state.entries[state.entries.length - 1]?.id !== lastBefore) publishRemote();
  speakNew();
  // The Hindi lane's line ended: audio the captions didn't turn into a spoken line is dropped.
  if ((ev.type === 'turn' && ev.lane === 'hi') || ev.type === 'clear') { nativeVoice.cut(); lineStart = 0; }
  else if ((ev.type === 'input' || ev.type === 'output') && ev.lane === 'hi' && !lineStart) lineStart = Date.now();
  if (!frame) frame = requestAnimationFrame(render);
}

function p(cls: string, text: string, lang?: string) {
  const el = document.createElement('p');
  el.className = cls;
  el.textContent = text;
  if (lang) el.lang = lang;
  return el;
}

function entryEl(e: Entry): HTMLElement {
  const div = document.createElement('div');
  div.className = `e ${e.who}${e.live ? ' live' : ''}${flagged.has(e.id) ? ' flagged' : ''}`;
  if (!e.live) { div.dataset.id = String(e.id); div.title = 'Tap to mark this line as wrong'; }
  const who = document.createElement('div');
  who.className = 'who';
  const name = document.createElement('b');
  // Lines are labelled by language, not by who spoke: English is shown in Hindi, Hindi in English.
  name.textContent = e.typed ? 'Typed' : e.who === 't' ? 'English' : 'हिंदी';
  who.append(name, e.who === 't' ? ' → हिंदी' : ' → English');
  div.append(who);
  const hiOut = e.who === 't';
  const src = p('src', e.src + (e.live && !e.tr ? ' …' : ''), hiOut ? 'en' : 'hi');
  const tr = e.tr ? p('tr', e.tr, hiOut ? 'hi' : 'en') : p('tr wait', 'translating…');
  if (!e.tr) div.append(src, tr);
  else if (hiOut) div.append(tr, p('rom', romanize(e.tr)), src);
  else div.append(tr, src, p('rom', romanize(e.src)));
  return div;
}

// Scrolls to the newest line. When it is too tall for the panel (a long line in a narrow panel),
// its translation is what matters, so the translation is kept in view rather than the small
// original and romanized text under it.
let autoTop = -1;
function followLatest() {
  const bottom = feed.scrollHeight - feed.clientHeight;
  const tr = feed.lastElementChild?.querySelector<HTMLElement>('.tr');
  let top = bottom;
  if (tr) {
    const feedTop = feed.getBoundingClientRect().top, r = tr.getBoundingClientRect();
    const trTop = r.top - feedTop + feed.scrollTop - 24; // clear of the fade at the top
    const trEnd = r.bottom - feedTop + feed.scrollTop + 8 - feed.clientHeight;
    if (trTop < bottom) top = Math.max(trTop, trEnd); // the translation's newest words win if even it doesn't fit
  }
  feed.scrollTop = Math.max(0, Math.min(bottom, top));
  autoTop = feed.scrollTop;
}

function render() {
  frame = 0;
  const list = visibleEntries(state);
  // Still following the newest line: at the bottom, or where followLatest last put it.
  const following = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60 || Math.abs(feed.scrollTop - autoTop) < 4;
  if (!list.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = app.dataset.status === 'paused' ? 'Paused. Tap play to resume.' : translator.isRunning || demo ? 'Listening… start talking.' : '';
    feed.replaceChildren(d);
  } else {
    feed.replaceChildren(...list.map(entryEl));
  }
  if (following) followLatest();
  const live = list.find((e) => e.live);
  app.dataset.live = live?.who ?? '';
  showStatus();
}

// ---- speaking Hindi aloud ----
let spokenUpTo = 0; // id of the last entry already spoken (or skipped)
let voiceFails = 0; // voice errors in a row
async function fetchAudio(text: string) {
  const r = await fetch('/api/speak', {
    method: 'POST',
    headers: { 'x-passcode': getPass(), 'content-type': 'application/json' },
    // Hindi translations are in Devanagari; anything else is an English one.
    body: JSON.stringify({ text, style: settings.voiceStyle, lang: /[\u0900-\u097F]/.test(text) ? 'hi' : 'en' }),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Speech failed (${r.status})`);
  return r;
}
// The mic is shut while this device speaks, and while a listening phone in the room does.
let selfSpeaking = false, phoneSpeaking = false, phoneRecording = false, selfRecording = false;
function holdMic() { translator.hold(selfSpeaking || phoneSpeaking || phoneRecording || selfRecording); }
// A joined phone is recording a clip: its words would reach this mic too and become a second line.
let recTimer: ReturnType<typeof setTimeout> | undefined;
function phoneRecords(on: boolean) {
  clearTimeout(recTimer);
  phoneRecording = on && settings.holdForPhone;
  if (phoneRecording) recTimer = setTimeout(() => { phoneRecording = false; holdMic(); }, (MAX_CLIP_SECONDS + 10) * 1000);
  holdMic();
}
const speaker = new Speaker({
  fetchAudio,
  onSpeaking(on) {
    if (on) voiceFails = 0;
    selfSpeaking = on;
    holdMic();
    app.classList.toggle('speaking', on);
  },
  // One slow or failed line is skipped; the voice is only switched off when it keeps failing.
  onError(msg) {
    log('voice_error', { message: msg });
    if (++voiceFails < 3) { alertInline(`Voice skipped a line: ${msg}`); return; }
    voiceFails = 0;
    alertInline(`Voice off: ${msg}`);
    settings.speak = false;
    applySettings();
  },
  // Line end to first sound, per line, so voice speed can be judged from the usage log.
  onTiming: (t) => log('voice', { ...t }),
});
// The line in progress has paused: fetch its speech now, so it can start as soon as the line ends.
function prefetchSpeech() {
  const live = liveEntry(state);
  if (!live?.tr) return;
  if (saysHere(live.who) && !(live.who === 't' && settings.voiceStyle === 'gemini')) speaker.prefetch(live.tr);
  if (link.lane === lineLang(live.who)) { ahead = { who: live.who, tr: live.tr }; publishRemote(); }
}
// Which lines this device says aloud. A listening phone takes its side, and this device then says
// the other side: the phone says the Hindi, this one the English (or the other way round).
function saysHere(who: string) {
  if (!settings.speak) return false;
  const lang = lineLang(who), phone = link.lane;
  if (phone) return lang !== phone;
  return settings.speakLines === 'both' || settings.speakLines === lang;
}
// Keeps the speech function warm while the voice is on, so a line doesn't wait for a cold start.
const WARM_MS = 4 * 60_000;
let lastWarm = 0;
function warmSpeech() {
  if (!settings.speak || Date.now() - lastWarm < WARM_MS) return;
  lastWarm = Date.now();
  fetch('/api/speak', { method: 'GET', cache: 'no-store' }).catch(() => {});
}
setInterval(warmSpeech, 30_000);

// The Gemini voice: the Hindi lane's own audio, so nothing is fetched (src/nativeVoice.ts).
const geminiVoice = () => settings.voiceStyle === 'gemini' && saysHere('t') && link.lane !== 'hi';
let lineStart = 0; // when the Hindi lane's line in progress first sent words, for the timing log
const nativeVoice = new NativeVoice({
  onSpeaking(on) {
    // After a line the whole mic is held, as for ElevenLabs; while you talk only the
    // into-English lane stops listening, so it doesn't translate the Hindi voice back.
    if (nativeVoice.mode === 'live') translator.holdLane('en', on);
    else translator.hold(on);
    app.classList.toggle('speaking', on);
  },
  onTiming: (t) => log('voice', { engine: 'gemini', ...t, lagMs: lineStart ? Date.now() - lineStart : null }),
});
function onSpeech(lane: Lane, data: string, mimeType: string) {
  if (lane === 'hi' && geminiVoice()) nativeVoice.add(data, mimeType);
}
// Any change to the voice ends what the Gemini voice is doing, and lets go of the mic.
function resetNativeVoice() {
  nativeVoice.stop();
  translator.hold(false);
  translator.holdLane('en', false);
}
function speakNew() {
  const last = state.entries[state.entries.length - 1];
  if (!last || last.id <= spokenUpTo) return;
  for (const e of state.entries) {
    if (e.id <= spokenUpTo) continue;
    if (link.lane === lineLang(e.who)) link.handOver(); // the listening phone says this one
    else if (e.clip || (!e.typed && saysHere(e.who))) {
      // Gemini voice: a heard Hindi line's audio has arrived already (after each line) or was spoken
      // already (while I talk). Typed and recorded lines have no live audio, so ElevenLabs says them.
      if (e.who === 't' && !e.clip && settings.voiceStyle === 'gemini') nativeVoice.say();
      else speaker.say(e.tr); // a recorded line is always said, like a typed one
    }
  }
  spokenUpTo = last.id;
  ahead = null;
}
function setSpeak(on: boolean) {
  settings.speak = on;
  if (on) warmSpeech();
  spokenUpTo = state.entries[state.entries.length - 1]?.id ?? 0; // never read out the backlog
  if (!on) { speaker.stop(); resetNativeVoice(); }
  else if (settings.voiceStyle === 'gemini') nativeVoice.ready(); // a tap: lets the audio play
  applySettings();
}

// ---- type in English, show and speak it in Hindi ----
// Always spoken, whether or not "Speak Hindi aloud" is on: saying it is the point of typing it.
let typing = false;
async function sendTyped(fromRemote?: string) {
  const box = $<HTMLInputElement>('typeText');
  const text = (fromRemote ?? box.value).trim();
  if (!text || typing) return;
  if (!getPass()) { alertInline('Enter the passcode first'); return; }
  typing = true;
  app.classList.add('typing');
  box.disabled = true;
  const t0 = Date.now();
  try {
    const r = await fetch('/api/translate', {
      method: 'POST',
      headers: { 'x-passcode': getPass(), 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.hi) throw new Error(body.error || `Translation failed (${r.status})`);
    log('typed', { ms: Date.now() - t0 });
    emit({ type: 'typed', src: text, tr: body.hi });
    autoTop = feed.scrollTop; // follow the typed line on the next render, even if scrolled up
    if (link.lane !== 'hi') speaker.say(body.hi); // else the listening phone says it
    if (fromRemote === undefined) box.value = '';
  } catch (e) {
    log('typed_error', { message: (e as Error).message });
    alertInline((e as Error).message);
  } finally {
    typing = false;
    app.classList.remove('typing');
    box.disabled = false;
    if (fromRemote === undefined) box.focus();
  }
}

// ---- status ----
const LABEL: Record<Status, string> = {
  idle: 'Not started', connecting: 'Connecting…', listening: 'Listening', paused: 'Paused',
  reconnecting: 'Reconnecting…', error: 'Stopped',
};
let note = ''; // a short message that briefly replaces the status
function showStatus() {
  const s = (app.dataset.status as Status) || 'idle';
  const who = app.dataset.live === 't' ? 'English' : app.dataset.live === 's' ? 'Hindi' : '';
  const rec = settings.mic === 'rec' && !translator.isRunning && $('start').hidden && !demo;
  $('status').textContent = note || (rec ? 'Tap to record' : s === 'listening' && who ? `Hearing ${who}` : LABEL[s]);
}
function setStatus(s: Status, detail?: string) {
  if (!demo) log('status', detail ? { status: s, detail } : { status: s });
  app.dataset.status = s;
  if (!frame) frame = requestAnimationFrame(render); // the empty panel's hint follows the status
  const label = s === 'paused' ? 'Resume listening (P)' : 'Pause listening (P)';
  $('pause').title = label;
  $('pause').setAttribute('aria-label', label);
  showStatus();
  if (s === 'error') showStart(detail || 'Something went wrong.');
  publishRemote();
}

// ---- translator ----
const translator = new Translator({
  async getToken(lane) {
    const r = await fetch('/api/token', { method: 'POST', headers: { 'x-passcode': getPass(), 'x-lane': lane, 'x-model': settings.model } });
    const body = await r.json().catch(() => ({}));
    if (refused(r.status, body, [401])) setPass('');
    if (!r.ok) {
      // Wrong passcode or a server that isn't set up won't fix itself; anything else is retried.
      const fatal = refused(r.status, body, [401, 400, 500]);
      throw Object.assign(new Error(body.error || `Token request failed (${r.status})`), { fatal });
    }
    if (body.fellBack) log('model_fallback', { lane, model: body.model });
    return body;
  },
  onEvent: emit,
  onSpeech,
  onPause: prefetchSpeech,
  onStatus: setStatus,
  onLevel: (rms) => { app.style.setProperty('--lvl', String(Math.min(1, rms * 4))); },
  // The saved mic was gone, so the default mic is in use: Settings should say so too.
  onTrace: (kind, data) => { if (kind === 'mic_fallback') { settings.device = ''; save(); } log(kind, data); },
});

// The app going off screen and the network going away explain slow reconnects in the usage log.
// Coming back (or back online) retries a dropped connection at once instead of after a wait.
// Android freezes an app that is off screen (switching to another app to paste a log is enough),
// so after more than a few seconds away the sessions may look open but no longer work: they are
// swapped for fresh ones as soon as nobody is mid-sentence.
const AWAY_MS = 3000;
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (!translator.isRunning) return;
  if (document.hidden) { hiddenAt = Date.now(); log('hidden'); return; }
  const away = hiddenAt ? Date.now() - hiddenAt : 0;
  log('visible', { awayMs: away });
  translator.retryNow();
  if (away > AWAY_MS) translator.freshStart(true);
});
window.addEventListener('offline', () => { if (translator.isRunning) log('offline'); });
window.addEventListener('online', () => { if (translator.isRunning) { log('online'); translator.retryNow(); } });

function showStart(error?: string) {
  $('start').hidden = false;
  $('passWrap').hidden = !!getPass();
  $('err').hidden = !error;
  $('err').textContent = error || '';
}

async function go() {
  const typed = $<HTMLInputElement>('pass').value.trim();
  if (typed) setPass(typed);
  if (!getPass()) { showStart('Enter the passcode first.'); return; }
  $('start').hidden = true;
  store(RUNNING, String(Date.now()));
  startHost();
  usage.newSession();
  log('start', {
    layout: settings.layout, present: settings.present ? settings.deck : false, mic: settings.mic, speak: settings.speak, voice: settings.voiceStyle,
    build: myScript ?? 'dev', ua: navigator.userAgent,
  });
  if (settings.mic === 'rec') { showStatus(); publishRemote(); } // tap to record: no live sessions
  else await listen();
  listDevices();
  render();
}

// Opens the mic and both lanes. Push to talk starts paused, also after switching mics.
async function listen() {
  await translator.start(settings.device || undefined);
  if (!translator.isRunning) return;
  log('mic', { label: translator.micLabel });
  if (settings.mic === 'ptt') translator.setPaused(true);
}

function togglePause() {
  if (demo) { demoPaused = !demoPaused; setStatus(demoPaused ? 'paused' : 'listening'); return; }
  if (translator.isRunning) translator.setPaused(!translator.isPaused);
}

// ---- push to talk ----
function talk(on: boolean) {
  if (settings.mic !== 'ptt' || !translator.isRunning) return;
  translator.setPaused(!on);
  $('ptt').classList.toggle('on', on);
}
function bindKeys(doc: Document) {
  doc.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest?.('input,select')) return;
    // Captions focused while presenting: slide keys go to the deck (Space stays push to talk).
    if (settings.present && isSlideKey(e.key) && !(e.code === 'Space' && settings.mic === 'ptt')) {
      if (forwardToDeck(e)) return;
    }
    if (e.code === 'Space' && !e.repeat) { e.preventDefault(); talk(true); }
    if (e.key === 'p' || e.key === 'P') togglePause();
  });
  doc.addEventListener('keyup', (e) => { if (e.code === 'Space') talk(false); });
}

// ---- mic list ----
async function listDevices() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default');
    const sel = $<HTMLSelectElement>('device');
    sel.replaceChildren(new Option('Default mic', ''), ...devs.map((d) => new Option(d.label || 'Microphone', d.deviceId)));
    sel.value = settings.device;
  } catch { /* no permission yet */ }
}

// ---- pop out: a Document Picture-in-Picture window stays on top of the slides ----
async function popOut() {
  const dpip = (window as unknown as { documentPictureInPicture?: { requestWindow(o: object): Promise<Window> } }).documentPictureInPicture;
  if (!dpip) { alertInline('Pop-out needs Chrome or Edge.'); return; }
  const pip = await dpip.requestWindow({ width: 420, height: 640 });
  document.querySelectorAll('link[rel=stylesheet], style').forEach((n) => pip.document.head.append(n.cloneNode(true)));
  pip.document.body.style.background = getComputedStyle(document.body).background;
  pip.document.body.append(app);
  bindKeys(pip.document);
  $('popout').hidden = true;
  pip.addEventListener('pagehide', () => { stage.append(app); $('popout').hidden = false; });
}
if (!('documentPictureInPicture' in window)) $('popout').hidden = true;
// ---- presentation mode: a slide deck in an iframe beside the captions (src/present.ts) ----
const DECK_FILE = 'hlt-deck-file';
let deckFile: DeckFile | null = (() => { try { return JSON.parse(localStorage.getItem(DECK_FILE) || 'null'); } catch { return null; } })();
const deckFrame = $<HTMLIFrameElement>('deck');
let deckLoaded = ''; // which deck the iframe shows, so settings changes don't restart the slides
function loadDeck() {
  const key = settings.deck === 'file' && deckFile ? `file:${deckFile.name}:${deckFile.html.length}` : settings.deck;
  if (key === deckLoaded) return;
  deckLoaded = key;
  const s = deckSource(settings.deck, deckFile);
  if ('srcdoc' in s) { deckFrame.removeAttribute('src'); deckFrame.srcdoc = s.srcdoc; }
  else { deckFrame.removeAttribute('srcdoc'); deckFrame.src = s.src; }
}
// Lay the deck out at a laptop-like size and scale it down to fit its box (src/present.ts).
function fitDeck() {
  const box = $('deckWrap'), k = deckScale(box.clientWidth, box.clientHeight);
  Object.assign(deckFrame.style, {
    width: `${box.clientWidth * k}px`, height: `${box.clientHeight * k}px`, transform: k > 1 ? `scale(${1 / k})` : '',
  });
}
new ResizeObserver(fitDeck).observe($('deckWrap'));
// Inside the deck, P still pauses, and Space is push to talk (not next slide) in push-to-talk mode.
deckFrame.addEventListener('load', () => {
  const doc = deckFrame.contentDocument;
  if (!doc) return;
  doc.documentElement.setAttribute('translate', 'no'); // decks are bilingual too; no auto-translate
  doc.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest?.('input,textarea,select')) return;
    if (e.code === 'Space' && settings.mic === 'ptt') { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) talk(true); }
    if (e.key === 'p' || e.key === 'P') togglePause();
  }, true);
  doc.addEventListener('keyup', (e) => { if (e.code === 'Space') talk(false); }, true);
});
function forwardToDeck(e: KeyboardEvent) {
  if (!sendDeckKey(e.key, e.code)) return false;
  e.preventDefault();
  return true;
}
function sendDeckKey(key: string, code = key) {
  const doc = deckFrame.contentDocument;
  if (!doc) return false;
  doc.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }));
  return true;
}
// The divider between slides and captions: drag to resize the captions, double-click to reset,
// arrow keys when focused. The size is a share of the screen, kept per layout (beside / below).
const splitter = $('splitter');
const isBelow = () => settings.presentLayout === 'below';
function applySplit() {
  const set = (k: string, v: number) => (v ? stage.style.setProperty(k, `${(v * 100).toFixed(2)}%`) : stage.style.removeProperty(k));
  set('--cap-w', settings.splitSide);
  set('--cap-h', settings.splitBelow);
}
function setSplit(captionsPx: number) {
  const r = stage.getBoundingClientRect();
  const v = clampSplit(captionsPx, isBelow() ? r.height : r.width);
  if (isBelow()) settings.splitBelow = v; else settings.splitSide = v;
  applySplit();
}
splitter.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  splitter.setPointerCapture(e.pointerId);
  splitter.classList.add('drag');
  stage.classList.add('dragging');
});
splitter.addEventListener('pointermove', (e) => {
  if (!splitter.hasPointerCapture(e.pointerId)) return;
  const r = stage.getBoundingClientRect();
  setSplit(isBelow() ? r.bottom - e.clientY : settings.presentLayout === 'left' ? e.clientX - r.left : r.right - e.clientX);
});
const endDrag = () => { splitter.classList.remove('drag'); stage.classList.remove('dragging'); save(); };
splitter.addEventListener('pointerup', endDrag);
splitter.addEventListener('pointercancel', endDrag);
splitter.addEventListener('dblclick', () => {
  if (isBelow()) settings.splitBelow = 0; else settings.splitSide = 0;
  applySplit(); save();
});
splitter.addEventListener('keydown', (e) => {
  const grow = isBelow() ? { ArrowUp: 1, ArrowDown: -1 } : settings.presentLayout === 'left' ? { ArrowRight: 1, ArrowLeft: -1 } : { ArrowLeft: 1, ArrowRight: -1 };
  const d = grow[e.key as keyof typeof grow];
  if (!d) return;
  e.preventDefault(); e.stopPropagation(); // not a slide key here
  const r = stage.getBoundingClientRect(), a = app.getBoundingClientRect();
  setSplit((isBelow() ? a.height : a.width) + d * 0.03 * (isBelow() ? r.height : r.width));
  save();
});
function fillDeckPicker() {
  const opts = DECKS.map((d) => new Option(d.title, d.id));
  if (deckFile) opts.push(new Option(`Your file: ${deckFile.name}`, 'file'));
  $<HTMLSelectElement>('deckPick').replaceChildren(...opts);
  $('deckInfo').textContent = deckFile ? 'Your file is kept in this browser until you open another.' : '';
}
async function openDeckFile(f: File) {
  const html = await f.text();
  deckFile = { name: f.name, html };
  try { localStorage.setItem(DECK_FILE, JSON.stringify(deckFile)); }
  catch { alertInline('Too big to keep: it shows until you reload'); }
  settings.deck = 'file';
  settings.present = true;
  fillDeckPicker();
  applySettings();
}
fillDeckPicker();

// ---- updates: a new deploy changes the hashed script name in index.html ----
const myScript = document.querySelector<HTMLScriptElement>('script[src*="/assets/"]')?.getAttribute('src');
async function checkForUpdate() {
  if (!myScript) return; // dev server
  try {
    const html = await (await fetch('/', { cache: 'no-store' })).text();
    const live = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    const ready = !!live && live !== myScript;
    $('gear').classList.toggle('update', ready);
    $('gear').title = ready ? 'Settings: a new version is ready' : 'Settings';
    $('refresh').classList.toggle('update', ready);
    $('refresh').textContent = ready ? 'Update ready: reload' : 'Reload app';
  } catch { /* offline */ }
}
setInterval(checkForUpdate, 5 * 60_000);
window.addEventListener('focus', () => { void checkForUpdate(); });
void checkForUpdate();

// ---- "that was wrong": tap a finished line to flag it, with an optional correction ----
let flagging: Entry | null = null;
let flagWhy = 'translation';
function openFlag(e: Entry) {
  flagging = e;
  flagWhy = 'translation';
  $('flagLine').textContent = `${e.tr}  ·  ${e.src}`;
  $<HTMLInputElement>('flagNote').value = '';
  showFlagWhy();
  $('flag').hidden = false;
}
function showFlagWhy() {
  $('flagWhy').querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === flagWhy)));
}
function saveFlag() {
  const e = flagging;
  if (!e) return;
  log('flag', { id: e.id, who: e.who, src: e.src, tr: e.tr, why: flagWhy, note: $<HTMLInputElement>('flagNote').value.trim() });
  flagged.add(e.id);
  $('flag').hidden = true;
  flagging = null;
  void usage.flush();
  render();
  alertInline(demo ? 'Demo: not saved' : settings.log ? 'Marked as wrong' : 'Usage log is off: not saved');
}
feed.addEventListener('click', (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>('.e[data-id]');
  const e = el && state.entries.find((x) => x.id === Number(el.dataset.id));
  if (e) openFlag(e);
});
$('flagWhy').addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (b) { flagWhy = b.dataset.v!; showFlagWhy(); }
});
$('flagSave').addEventListener('click', saveFlag);
$<HTMLInputElement>('flagNote').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveFlag(); });
$('flagCancel').addEventListener('click', () => { $('flag').hidden = true; flagging = null; });

// The log from the server, or (no database yet) what is still waiting in this browser.
async function fetchUsage(days: number) {
  await usage.flush();
  const r = await fetch(`/api/usage?days=${days}`, { headers: { 'x-passcode': getPass() } });
  const body = await r.json().catch(() => ({}));
  if (r.status === 503) {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const events = usage.unsent().filter((e) => e.t >= since);
    return { days, sessions: summarize(events.map((e) => ({ ...e, data: e.data ?? {} }))), events, source: 'browser' };
  }
  if (!r.ok) throw new Error(body.error || `Failed (${r.status})`);
  return body;
}
async function downloadUsage() {
  const info = $('usageInfo');
  info.textContent = 'Downloading…';
  try {
    const body = await fetchUsage(30);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(body, null, 1)], { type: 'application/json' }));
    a.download = `translator-usage-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    info.textContent = `${body.sessions.length} sessions, ${body.events.length} events (last 30 days)`;
  } catch (e) {
    info.textContent = (e as Error).message;
  }
}
// The Android app can't save downloads, so the log can also be copied and pasted anywhere.
// The text also lands in a box below, so a second tap (or a long-press) copies it if the first can't.
async function copyUsage() {
  const info = $('usageInfo'), box = $<HTMLTextAreaElement>('usageText');
  try {
    if (!box.value) {
      info.textContent = 'Getting the log…';
      // Only the newest sessions that fit: a chat cuts off a long paste.
      const body = { days: 1, ...recentForPaste(await fetchUsage(1)) };
      box.value = JSON.stringify(body);
      box.hidden = false;
      info.textContent = `Latest ${body.sessions.length} session${body.sessions.length === 1 ? '' : 's'}, ${body.events.length} events`;
    }
    box.select();
    let ok = false;
    try { await navigator.clipboard.writeText(box.value); ok = true; } catch { ok = document.execCommand('copy'); }
    info.textContent = ok ? `Copied (${Math.max(1, Math.round(box.value.length / 1024))} KB). Paste it to Claude.` : 'Tap Copy again, or long-press the text below.';
  } catch (e) {
    info.textContent = (e as Error).message;
  }
}
function showUsageInfo() {
  $('usageInfo').textContent = usage.pending ? `${usage.pending} events waiting to upload` : '';
}

let noteTimer: ReturnType<typeof setTimeout> | undefined;
function alertInline(msg: string) {
  note = msg;
  showStatus();
  clearTimeout(noteTimer); // a newer message gets its full 3 s
  noteTimer = setTimeout(() => { note = ''; showStatus(); }, 3000);
}

// ---- phone remote (src/remote.ts, server/remote.ts) ----
// Laptop side: with "Control from my phone" on, it waits for a phone's commands under a 4-digit
// code and tells the phone what it is doing. Phone side: "Use this phone as a remote" on the start
// screen joins that code; the phone remembers it and opens straight into the remote next time.
const RCODE = 'hlt-remote-code', RJOIN = 'hlt-remote-join';
const stored = (k: string) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const store = (k: string, v: string) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* ignore */ } };
const RUNNING = 'hlt-running'; // set by Start, so a page that starts over by itself can tell
let hostCode = stored(RCODE);
if (!isCode(hostCode)) store(RCODE, (hostCode = newCode()));

const host = new RemoteHost({
  fetch: (u, i) => fetch(u, i),
  passcode: getPass,
  onCmd: runRemoteCmd,
  onRemote(on) {
    app.classList.toggle('remote-on', on);
    showRemoteInfo();
    alertInline(on ? 'Phone connected' : 'Phone left');
  },
  onError(msg) { $('rinfo').textContent = msg; },
});
// Line ids start again after New chat or a reload, so the listening phone is told which run they
// belong to.
const pageSid = Math.random().toString(36).slice(2, 8);
let clears = 0;
let ahead: { who: string; tr: string } | null = null; // the paused line a listening phone may prefetch
function hostState(): HostState {
  const last = state.entries[state.entries.length - 1];
  return {
    // Tap to record has no live session, but once started it is as ready as "listening".
    status: settings.mic === 'rec' && $('start').hidden && !translator.isRunning ? 'listening' : app.dataset.status || 'idle',
    speak: settings.speak, present: settings.present,
    line: last ? { who: last.who, src: last.src, tr: last.tr } : null,
    sid: `${pageSid}${clears}`,
    lines: state.entries.slice(-4).map((e) => ({ id: e.id, who: e.who, src: e.src, tr: e.tr, ...(e.typed ? { typed: true } : {}) })),
    ahead,
  };
}
function publishRemote() { if (host.running) host.publish(hostState()); }
function startHost() {
  if (!settings.remote || !getPass()) { host.stop(); showRemoteInfo(); return; }
  if (host.code !== hostCode) host.start(hostCode, hostState());
  showRemoteInfo();
}
function showRemoteInfo() {
  $('rcode').textContent = hostCode;
  const phone = link.lane;
  $('rinfo').textContent = !settings.remote ? '' : !getPass() ? 'Enter the passcode and start listening first.'
    : phone ? `A phone is saying the ${LANG_NAME[phone]}${settings.speak ? `; this device says the ${LANG_NAME[phone === 'hi' ? 'en' : 'hi']}` : ' (turn the voice on here for the other side)'}.`
    : host.remote ? 'Your phone is connected.' : 'Waiting for your phone…';
  showJoinQr();
}
const LANG_NAME: Record<Hear, string> = { hi: 'Hindi', en: 'English' };
// The link a listening phone opens: this code, and the passcode in the #fragment (never sent to
// the server), so a guest doesn't have to type anything.
function joinLink() { return `${location.origin}/?join=${hostCode}&hear=hi#p=${encodeURIComponent(getPass())}`; }
let qrFor = '';
function showJoinQr() {
  const url = settings.remote && getPass() ? joinLink() : '';
  if (url === qrFor) return;
  qrFor = url;
  if (!url) { $('rqr').replaceChildren(); return; }
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  $('rqr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}
async function shareJoinLink() {
  const url = joinLink();
  try {
    if (navigator.share) { await navigator.share({ title: 'Live translate', text: 'Hear the Hindi translation on this phone', url }); return; }
    await navigator.clipboard.writeText(url);
    alertInline('Link copied');
  } catch (e) {
    if ((e as Error).name !== 'AbortError') alertInline('Couldn’t share the link');
  }
}
// Laptop side of the listening phone.
const link = new ListenerLink({
  onHold(on) { phoneSpeaking = on; holdMic(); },
  onChange(lane) {
    if (!demo) log('listener', { lane });
    app.classList.toggle('phone-hi', lane === 'hi');
    app.classList.toggle('phone-en', lane === 'en');
    alertInline(lane ? `Phone joined: it says the ${LANG_NAME[lane]}` : 'Listening phone left');
    showRemoteInfo();
  },
  holdMic: () => settings.holdForPhone,
});
setInterval(() => link.check(), 5000);
let typedChain = Promise.resolve();
function runRemoteCmd(c: Command) {
  if (c.do === 'speaking') { link.speaking(c.on); return; }
  if (c.do === 'listener') { link.heard(c.lane); return; }
  if (c.do === 'recording') { phoneRecords(c.on); return; }
  if (c.do === 'clip') {
    phoneRecords(false);
    if (!demo) log('clip', { who: c.who });
    emit({ type: 'clip', who: c.who, src: c.src, tr: c.tr });
    autoTop = feed.scrollTop; // follow it, like a typed line
    return;
  }
  if (!demo) log('remote', { do: c.do });
  switch (c.do) {
    case 'next': case 'prev':
      if (settings.present) sendDeckKey(c.do === 'next' ? 'ArrowRight' : 'ArrowLeft');
      break;
    case 'listen':
      if (demo) { demoPaused = !c.on; setStatus(demoPaused ? 'paused' : 'listening'); }
      else if (translator.isRunning) translator.setPaused(!c.on);
      break;
    case 'voice': setSpeak(c.on); break;
    case 'type': typedChain = typedChain.then(() => sendTyped(c.text)); break;
  }
}

const client = new RemoteClient({
  fetch: (u, i) => fetch(u, i),
  passcode: getPass,
  onView(v) {
    const back = v.host && !view.host;
    view = v;
    renderRemote();
    for (const text of hearFeed.take(v.state)) phoneSpeaker.say(text);
    const early = hearFeed.ahead(v.state);
    if (early) phoneSpeaker.prefetch(early);
    if (back) beat(); // the laptop (re)appeared: tell it at once which side this phone says
  },
  onError(msg, fatal) {
    if (fatal) { if (/passcode/i.test(msg)) setPass(''); showJoin(msg); }
    else remoteNote(msg);
  },
});
let view: ClientView = { state: null, host: false };
let rnote = '';

// ---- listening phone (src/listener.ts): this phone says one side of the translation aloud ----
const hearFeed = new ListenerFeed();
let phoneFails = 0;
const phoneSpeaker = new Speaker({
  fetchAudio,
  onSpeaking(on) {
    if (on) phoneFails = 0;
    $('remote').classList.toggle('speaking', on);
    void client.send({ do: 'speaking', on }, true);
  },
  onError(msg) {
    if (++phoneFails >= 3) { phoneFails = 0; setHear('off'); remoteNote(`Voice off: ${msg}`); }
    else remoteNote(`Voice skipped a line: ${msg}`);
  },
});
const hearing = () => (settings.hear === 'off' ? null : settings.hear);

// ---- tap to record, tap again to send (server/clip.ts) ----
// The panel (Mic: Tap to record) shows a हिंदी and an English button; with a listening phone joined,
// each device keeps only the button of the language it says aloud, since that's who is next to it.
// A joined phone records the same way and hands the translated line to the panel.
const recorder = new ClipRecorder();
let recLang: Hear | null = null; // the button recording now
let recSending = false;
let recTick: ReturnType<typeof setInterval> | undefined;
let recOnPhone = false; // this recording was started on the joined-phone screen
function showRec() {
  const secs = Math.floor(recorder.seconds), time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  document.querySelectorAll<HTMLButtonElement>('.recbtn').forEach((b) => {
    const lang = b.dataset.lang as Hear, mine = lang === recLang;
    b.dataset.state = mine ? (recSending ? 'send' : 'rec') : 'idle';
    b.disabled = (!!recLang && !mine) || (mine && recSending);
    b.querySelector('span')!.textContent = mine && recSending ? 'Translating…' : mine ? `${time}  Tap to send` : lang === 'hi' ? 'हिंदी' : 'English';
  });
}
function recordHold(on: boolean) {
  if (recOnPhone) void client.send({ do: 'recording', on }, true);
  else { selfRecording = on; holdMic(); }
}
async function tapRecord(lang: Hear, onPhone: boolean) {
  if (recSending) return;
  if (!recLang) {
    (onPhone ? phoneSpeaker : speaker).stop(); // its own voice would end up in the recording
    try { await recorder.start(); } catch (e) { (onPhone ? remoteNote : alertInline)(`No mic: ${(e as Error).message}`); return; }
    recLang = lang;
    recOnPhone = onPhone;
    recordHold(true);
    recTick = setInterval(() => { if (recorder.seconds >= MAX_CLIP_SECONDS) void tapRecord(lang, onPhone); else showRec(); }, 250);
    showRec();
    return;
  }
  if (lang !== recLang) return;
  clearInterval(recTick);
  const wav = recorder.stop();
  const note = recOnPhone ? remoteNote : alertInline;
  if (!wav) { recLang = null; recordHold(false); showRec(); note('Too short: tap, speak, then tap again'); return; }
  recSending = true;
  showRec();
  const t0 = Date.now();
  try {
    const r = await fetch('/api/clip', {
      method: 'POST',
      headers: { 'x-passcode': getPass(), 'content-type': 'application/json' },
      body: JSON.stringify({ audio: toBase64(wav), mime: 'audio/wav', lang }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.tr) throw new Error(body.error || `Translation failed (${r.status})`);
    if (recOnPhone) {
      // The panel adds it to the captions; whichever device says that side speaks it.
      if (await client.send({ do: 'clip', who: body.who, src: body.src, tr: body.tr })) remoteNote(`Sent: ${body.tr}`);
      else recordHold(false);
    } else {
      selfRecording = false;
      holdMic();
      if (!demo) log('clip', { who: body.who, ms: Date.now() - t0, here: true });
      emit({ type: 'clip', who: body.who, src: body.src, tr: body.tr });
      autoTop = feed.scrollTop; // follow it, like a typed line
    }
  } catch (e) {
    recordHold(false);
    note((e as Error).message);
  } finally {
    recLang = null;
    recSending = false;
    showRec();
  }
}

function beat() { if (client.code) void client.send({ do: 'listener', lane: hearing() }, true); }
setInterval(() => { if (client.code && hearing()) beat(); }, LISTENER_BEAT_MS);
function setHear(h: Settings['hear']) {
  settings.hear = h;
  hearFeed.lane = hearing();
  if (!hearFeed.lane) phoneSpeaker.stop();
  applySettings();
  beat();
  keepAwake();
  renderRemote();
}
// A listening phone must stay on screen (Android freezes a page that isn't), so it keeps it awake.
let wake: { release(): Promise<void> } | null = null;
async function keepAwake() {
  const want = !!client.code && !!hearing() && !document.hidden;
  if (!want) { void wake?.release().catch(() => {}); wake = null; return; }
  if (wake) return;
  try { wake = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null; } catch { wake = null; }
}
document.addEventListener('visibilitychange', () => { wake = null; void keepAwake(); });
// Sound needs one tap on the page first (autoplay rules), e.g. after opening a join link.
const soundReady = () => (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive ?? true;
function openRemote() {
  $('remote').hidden = false;
  const code = stored(RJOIN);
  if (isCode(code) && getPass()) joinRemote(code); else showJoin();
}
function showJoin(error?: string) {
  client.leave();
  $('rjoin').hidden = false;
  $('rpad').hidden = true;
  $('rpassWrap').hidden = !!getPass();
  $<HTMLInputElement>('rjoinCode').value = stored(RJOIN);
  $('rerr').hidden = !error;
  $('rerr').textContent = error || '';
}
function joinRemote(code: string) {
  store(RJOIN, code);
  view = { state: null, host: false };
  hearFeed.reset();
  hearFeed.lane = hearing();
  $('rjoin').hidden = true;
  $('rpad').hidden = false;
  client.join(code);
  beat();
  void keepAwake();
  renderRemote();
}
function leaveRemote() {
  if (recLang && recOnPhone && !recSending) { clearInterval(recTick); recorder.stop(); recordHold(false); recLang = null; showRec(); }
  if (hearing()) void client.send({ do: 'listener', lane: null }, true);
  phoneSpeaker.stop();
  client.leave();
  void keepAwake();
  store(RJOIN, '');
  $('remote').hidden = true;
  showStart();
}
function remoteNote(msg: string) {
  rnote = msg;
  renderRemote();
  setTimeout(() => { if (rnote === msg) { rnote = ''; renderRemote(); } }, 3000);
}
function renderRemote() {
  const st = view.state, on = view.host && !!st;
  const status = !on ? 'gone' : st.status;
  $('remote').dataset.status = status;
  const hear = hearing();
  $('remote').classList.toggle('hearing', !!hear);
  $('remote').dataset.hear = settings.hear;
  $('rhearChip').textContent = hear === 'hi' ? 'हिंदी' : hear === 'en' ? 'English' : 'Remote';
  $('rsound').hidden = !hear || soundReady();
  $('rstatus').textContent = rnote || (!on ? `Looking for the laptop (code ${client.code})…`
    : st.status === 'idle' || st.status === 'error' ? 'Laptop connected: press Start there'
    : hear && st.status === 'listening' ? `Saying the ${hear === 'hi' ? 'हिंदी' : 'English'} here`
    : `Laptop: ${LABEL[st.status as Status] ?? st.status}`);
  const running = on && (st.status === 'listening' || st.status === 'paused' || st.status === 'reconnecting');
  const paused = on && st.status === 'paused';
  $('rlisten').textContent = paused ? 'Resume listening' : 'Pause listening';
  $<HTMLButtonElement>('rlisten').disabled = !running;
  $('rvoice').textContent = on && st.speak ? 'Voice on' : 'Voice off';
  $('rvoice').setAttribute('aria-pressed', String(on && st.speak));
  $<HTMLButtonElement>('rvoice').disabled = !on;
  for (const id of ['rprev', 'rnext']) {
    $<HTMLButtonElement>(id).disabled = !on || !st.present;
    $(id).title = on && !st.present ? 'Turn on the presentation on the laptop' : '';
  }
  const box = $('rline');
  // A listening phone shows the last few lines in its own language: the translations it says, and
  // what was said in its language (its own recordings) as given; a remote shows the newest caption.
  const lines = !on ? [] : hear ? (st.lines ?? []).filter((l) => l.tr).slice(-4)
    : st.line?.tr ? [st.line] : [];
  if (!lines.length) {
    const hint = document.createElement('p');
    hint.className = 'rhint';
    hint.textContent = !on ? 'Open Settings → Second phone on the main device, turn it on, and check the code.'
      : hear ? `The ${hear === 'hi' ? 'हिंदी' : 'English'} translations show here and are said aloud.` : 'The newest caption shows here.';
    box.replaceChildren(hint);
  } else {
    box.replaceChildren(...lines.flatMap((l) => {
      const tr = lineLang(l.who); // the translation's language; the words said are the other one
      const mine = !hear || tr === hear; // in this phone's language: the translation, else what was said
      return [p(`tr ${mine ? '' : 'own'}`, mine ? l.tr : l.src, mine ? tr : hear), p('src', mine ? l.src : l.tr, mine ? (tr === 'hi' ? 'en' : 'hi') : tr)];
    }));
  }
}
async function remoteSend(btn: HTMLElement | null, cmd: Command) {
  btn?.classList.remove('sent');
  if (await client.send(cmd)) {
    if (btn) { void btn.offsetWidth; btn.classList.add('sent'); }
    // Show the change right away; the laptop's next state confirms it.
    if (view.state && cmd.do === 'voice') view.state = { ...view.state, speak: cmd.on };
    if (view.state && cmd.do === 'listen') view.state = { ...view.state, status: cmd.on ? 'listening' : 'paused' };
    renderRemote();
    return true;
  }
  return false;
}

// ---- wiring ----
const SIZES: Settings['size'][] = ['s', 'm', 'l'];
$('size').addEventListener('click', () => { settings.size = SIZES[(SIZES.indexOf(settings.size) + 1) % 3]; applySettings(); });
document.querySelectorAll<HTMLElement>('.seg').forEach((seg) =>
  seg.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    (settings as unknown as Record<string, string>)[seg.dataset.key!] = b.dataset.v!;
    applySettings();
    if (seg.dataset.key === 'voiceStyle' || seg.dataset.key === 'geminiTiming') {
      speaker.stop();
      resetNativeVoice();
      if (geminiVoice()) nativeVoice.ready();
    }
    // New sessions on the chosen model, at the next pause.
    if (seg.dataset.key === 'model' && translator.isRunning) translator.freshStart(true);
    if (seg.dataset.key === 'mic') {
      if (settings.mic === 'rec') { if (translator.isRunning) translator.stop(); showStatus(); }
      else if (translator.isRunning) translator.setPaused(settings.mic === 'ptt');
      else if ($('start').hidden && !demo && getPass()) void listen(); // back from tap to record
    }
  }));
$<HTMLInputElement>('speak').addEventListener('change', (e) => setSpeak((e.target as HTMLInputElement).checked));
$('voice').addEventListener('click', () => setSpeak(!settings.speak));
$<HTMLInputElement>('volume').addEventListener('input', (e) => { settings.volume = Number((e.target as HTMLInputElement).value); applySettings(); });
$('testVoice').addEventListener('click', () => {
  // The Gemini voice only exists while translating, so there is nothing to test ahead of time.
  if (settings.voiceStyle === 'gemini') { alertInline('The Gemini voice is the live translation itself: say something in English to hear it.'); return; }
  speaker.stop();
  speaker.say('नमस्ते बच्चों, आज हम कुछ नया सीखेंगे।');
});
$<HTMLInputElement>('rom').addEventListener('change', (e) => { settings.rom = (e.target as HTMLInputElement).checked; applySettings(); });
$<HTMLInputElement>('log').addEventListener('change', (e) => { settings.log = (e.target as HTMLInputElement).checked; applySettings(); showUsageInfo(); });
$('usageDl').addEventListener('click', () => { void downloadUsage(); });
$('usageCopy').addEventListener('click', () => { void copyUsage(); });
$<HTMLInputElement>('orig').addEventListener('change', (e) => { settings.orig = (e.target as HTMLInputElement).checked; applySettings(); });
$<HTMLSelectElement>('device').addEventListener('change', async (e) => {
  settings.device = (e.target as HTMLSelectElement).value;
  applySettings();
  if (translator.isRunning) await listen(); // start() ends the current run first
});
function openSettings() { listDevices(); showUsageInfo(); $('settings').hidden = false; }
$('gear').addEventListener('click', openSettings);
$('startSettings').addEventListener('click', openSettings); // mic choice and Copy log, even when Start fails
$('done').addEventListener('click', () => { $('settings').hidden = true; });
// New chat: empty panel, a new usage-log session, and fresh Live sessions that don't remember
// what was said before.
$('newChat').addEventListener('click', () => {
  emit({ type: 'clear' });
  if (!translator.isRunning) return;
  usage.newSession();
  log('new_chat');
  translator.freshStart();
});
$('forget').addEventListener('click', () => { setPass(''); $('forget').textContent = 'Passcode forgotten'; });
$('pause').addEventListener('click', togglePause);
$('presentBtn').addEventListener('click', () => { settings.present = !settings.present; applySettings(); });
$<HTMLInputElement>('present').addEventListener('change', (e) => { settings.present = (e.target as HTMLInputElement).checked; applySettings(); });
$<HTMLSelectElement>('deckPick').addEventListener('change', (e) => { settings.deck = (e.target as HTMLSelectElement).value; applySettings(); });
$('deckOpen').addEventListener('click', () => $('deckFile').click());
$<HTMLInputElement>('deckFile').addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) openDeckFile(f).catch((err) => alertInline((err as Error).message));
  (e.target as HTMLInputElement).value = '';
});
$('typeBtn').addEventListener('click', () => {
  settings.type = !settings.type;
  applySettings();
  if (settings.type) $('typeText').focus();
});
$('typeForm').addEventListener('submit', (e) => { e.preventDefault(); void sendTyped(); });
$('popout').addEventListener('click', () => { popOut().catch((e) => alertInline(e.message)); });
$('go').addEventListener('click', go);
$('refresh').addEventListener('click', () => { store(RUNNING, ''); location.reload(); });
$<HTMLInputElement>('pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
const ptt = $('ptt');
ptt.addEventListener('pointerdown', (e) => { try { ptt.setPointerCapture(e.pointerId); } catch { /* fine */ } talk(true); });
ptt.addEventListener('pointerup', () => talk(false));
ptt.addEventListener('pointerleave', () => talk(false));
ptt.addEventListener('pointercancel', () => talk(false));
// Holding a button on a phone opens the browser's long-press menu (Back, Reload, Share…) and
// cancels the hold: not on the talk and record buttons.
document.querySelectorAll<HTMLElement>('.ptt, .recbtn').forEach((b) => b.addEventListener('contextmenu', (e) => e.preventDefault()));
bindKeys(document);
$<HTMLInputElement>('remoteOn').addEventListener('change', (e) => { settings.remote = (e.target as HTMLInputElement).checked; applySettings(); startHost(); });
$('rnew').addEventListener('click', () => { store(RCODE, (hostCode = newCode())); host.stop(); app.classList.remove('remote-on'); startHost(); });
$('useRemote').addEventListener('click', openRemote);
const HEARS: Settings['hear'][] = ['hi', 'en', 'off'];
$('rhearChip').addEventListener('click', () => setHear(HEARS[(HEARS.indexOf(settings.hear) + 1) % 3]));
$('rsound').addEventListener('click', () => { phoneSpeaker.say(settings.hear === 'en' ? 'Sound is on.' : 'आवाज़ चालू है।'); renderRemote(); });
$('rshare').addEventListener('click', () => { void shareJoinLink(); });
document.querySelectorAll<HTMLButtonElement>('.recbtn').forEach((b) => b.addEventListener('click', () => {
  void tapRecord(b.dataset.lang as Hear, !!b.closest('#remote'));
}));
$<HTMLInputElement>('holdForPhone').addEventListener('change', (e) => {
  settings.holdForPhone = (e.target as HTMLInputElement).checked;
  if (!settings.holdForPhone) link.release();
  applySettings();
});
$('rback').addEventListener('click', () => { $('remote').hidden = true; });
$('rleave').addEventListener('click', leaveRemote);
$('rjoin').addEventListener('submit', (e) => {
  e.preventDefault();
  const pass = $<HTMLInputElement>('rpass').value.trim();
  if (pass) setPass(pass);
  const code = $<HTMLInputElement>('rjoinCode').value.trim();
  if (!getPass()) { showJoin('Enter the passcode first.'); return; }
  if (!isCode(code)) { showJoin('The code is the 4 digits shown on the laptop.'); return; }
  joinRemote(code);
});
$('rprev').addEventListener('click', (e) => { void remoteSend(e.currentTarget as HTMLElement, { do: 'prev' }); });
$('rnext').addEventListener('click', (e) => { void remoteSend(e.currentTarget as HTMLElement, { do: 'next' }); });
$('rlisten').addEventListener('click', (e) => { void remoteSend(e.currentTarget as HTMLElement, { do: 'listen', on: view.state?.status === 'paused' }); });
$('rvoice').addEventListener('click', (e) => { void remoteSend(e.currentTarget as HTMLElement, { do: 'voice', on: !view.state?.speak }); });
$('rtypeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const box = $<HTMLInputElement>('rtype'), text = box.value.trim();
  if (!text) return;
  $('remote').classList.add('typing');
  if (await remoteSend(null, { do: 'type', text })) { box.value = ''; remoteNote('Sent: the laptop will say it'); }
  $('remote').classList.remove('typing');
});

let demoPaused = false;
applySettings();
if (demo) {
  $('start').hidden = true;
  setStatus('listening');
  startDemo(emit, () => demoPaused);
  render();
} else {
  setStatus('idle');
  // The page started over while it was listening (Android restarted the app, or the page crashed).
  // Say so, since otherwise it just looks like the start screen, and point at the log.
  const ranAt = Number(stored(RUNNING));
  store(RUNNING, '');
  if (ranAt && Date.now() - ranAt < 2 * 60_000) {
    showStart('The app restarted by itself while starting. Tap "Settings and usage log", then "Copy latest sessions", and send it to Claude.');
    usage.newSession();
    log('restarted', { agoMs: Date.now() - ranAt });
  } else showStart();
  // A join link (from the laptop's QR code): ?join=1234&hear=hi#p=passcode
  const q = new URLSearchParams(location.search);
  const joinCode = q.get('join'), linkPass = new URLSearchParams(location.hash.slice(1)).get('p');
  if (isCode(joinCode)) {
    if (linkPass) setPass(linkPass);
    store(RJOIN, joinCode);
    const h = q.get('hear');
    settings.hear = isHear(h) ? h : 'off';
    applySettings();
    history.replaceState(null, '', location.pathname); // keep the passcode out of the address bar
  }
  if (isCode(stored(RJOIN))) openRemote(); // this phone was last used as a remote or to listen
}
startHost();
