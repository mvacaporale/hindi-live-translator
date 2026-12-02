import './styles.css';
import { startDemo } from './demo';
import { romanize } from './romanize';
import { initialState, reduce, visibleEntries, type Entry, type TranscriptEvent } from './transcript';
import { Speaker } from './speaker';
import { Translator, type Status } from './translator';

// ---- settings (defaults are the picks from the mockup) ----
interface Settings {
  layout: 'side' | 'bottom' | 'card';
  bar: 'compact' | 'minimal'; // top bar style; Minimal drops the You/Class chips
  size: 's' | 'm' | 'l';
  theme: 'light' | 'dark';
  mic: 'auto' | 'ptt';
  rom: boolean;
  speak: boolean; // read Hindi translations aloud (ElevenLabs)
  voiceStyle: 'soft' | 'warm' | 'clear' | 'custom' | 'satyam'; // presets in server/speak.ts
  volume: number;
  orig: boolean;
  device: string;
}
const DEFAULTS: Settings = { layout: 'side', bar: 'compact', size: 'm', theme: 'light', mic: 'auto', rom: true, orig: true, device: '', speak: false, voiceStyle: 'soft', volume: 0.8 };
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
const app = $('app'), feed = $('feed');
const demo = new URLSearchParams(location.search).has('demo');

function applySettings() {
  Object.assign(app.dataset, { layout: settings.layout, bar: settings.bar, size: settings.size, theme: settings.theme, mic: settings.mic });
  app.classList.toggle('rom-on', settings.rom);
  app.classList.toggle('orig-on', settings.orig);
  $('sizeLetter').textContent = settings.size.toUpperCase();
  app.classList.toggle('speak-on', settings.speak);
  document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
    const k = seg.dataset.key as keyof Settings;
    seg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === settings[k])));
  });
  $<HTMLInputElement>('rom').checked = settings.rom;
  $<HTMLInputElement>('speak').checked = settings.speak;
  $('voice').setAttribute('aria-pressed', String(settings.speak));
  $<HTMLInputElement>('orig').checked = settings.orig;
  $<HTMLInputElement>('volume').value = String(settings.volume);
  speaker.volume = settings.volume;
  document.body.style.background = settings.theme === 'dark' ? '#11131c' : '#fff';
  save();
}

// ---- captions ----
let state = initialState();
let frame = 0;
function emit(ev: TranscriptEvent) {
  state = reduce(state, ev);
  speakNew();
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
  div.className = `e ${e.who}${e.live ? ' live' : ''}`;
  const who = document.createElement('div');
  who.className = 'who';
  const name = document.createElement('b');
  name.textContent = e.who === 't' ? 'You' : 'Class';
  who.append(name, e.who === 't' ? ' English → हिंदी' : ' हिंदी → English');
  div.append(who);
  const hiOut = e.who === 't';
  const src = p('src', e.src + (e.live && !e.tr ? ' …' : ''), hiOut ? 'en' : 'hi');
  const tr = e.tr ? p('tr', e.tr, hiOut ? 'hi' : 'en') : p('tr wait', 'translating…');
  if (!e.tr) div.append(src, tr);
  else if (hiOut) div.append(tr, p('rom', romanize(e.tr)), src);
  else div.append(tr, src, p('rom', romanize(e.src)));
  return div;
}

function render() {
  frame = 0;
  const list = visibleEntries(state);
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
  if (!list.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = translator.isRunning || demo ? 'Listening… start talking.' : '';
    feed.replaceChildren(d);
  } else {
    feed.replaceChildren(...list.map(entryEl));
  }
  if (atBottom) feed.scrollTop = feed.scrollHeight;
  const live = list.find((e) => e.live);
  $('pt').classList.toggle('on', live?.who === 't');
  $('ps').classList.toggle('on', live?.who === 's');
  app.dataset.live = live?.who ?? '';
  showStatus();
}

// ---- speaking Hindi aloud ----
let spokenUpTo = 0; // id of the last entry already spoken (or skipped)
const speaker = new Speaker({
  async fetchAudio(text) {
    const r = await fetch('/api/speak', {
      method: 'POST',
      headers: { 'x-passcode': getPass(), 'content-type': 'application/json' },
      body: JSON.stringify({ text, style: settings.voiceStyle }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Speech failed (${r.status})`);
    return r;
  },
  onSpeaking(on) {
    translator.hold(on);
    app.classList.toggle('speaking', on);
  },
  onError(msg) { alertInline(`Voice off: ${msg}`); settings.speak = false; applySettings(); },
});
function speakNew() {
  const last = state.entries[state.entries.length - 1];
  if (!last || last.id <= spokenUpTo) return;
  for (const e of state.entries) {
    if (e.id > spokenUpTo && e.who === 't' && settings.speak) speaker.say(e.tr);
  }
  spokenUpTo = last.id;
}
function setSpeak(on: boolean) {
  settings.speak = on;
  spokenUpTo = state.entries[state.entries.length - 1]?.id ?? 0; // never read out the backlog
  if (!on) speaker.stop();
  applySettings();
}

// ---- status ----
const LABEL: Record<Status, string> = {
  idle: 'Not started', connecting: 'Connecting…', listening: 'Listening', paused: 'Paused',
  reconnecting: 'Reconnecting…', error: 'Stopped',
};
let note = ''; // a short message that briefly replaces the status
function showStatus() {
  const s = (app.dataset.status as Status) || 'idle';
  const who = app.dataset.live === 't' ? 'You' : app.dataset.live === 's' ? 'Class' : '';
  // The Minimal bar has no You/Class chips, so the status says who is talking.
  $('status').textContent = note || (s === 'listening' && who && settings.bar === 'minimal' ? `${who} speaking` : LABEL[s]);
}
function setStatus(s: Status, detail?: string) {
  app.dataset.status = s;
  const label = s === 'paused' ? 'Resume listening (P)' : 'Pause listening (P)';
  $('pause').title = label;
  $('pause').setAttribute('aria-label', label);
  showStatus();
  if (s === 'error') showStart(detail || 'Something went wrong.');
}

// ---- translator ----
const translator = new Translator({
  async getToken(lane) {
    const r = await fetch('/api/token', { method: 'POST', headers: { 'x-passcode': getPass(), 'x-lane': lane } });
    const body = await r.json().catch(() => ({}));
    if (r.status === 401) setPass('');
    if (!r.ok) throw new Error(body.error || `Token request failed (${r.status})`);
    return body;
  },
  onEvent: emit,
  onStatus: setStatus,
  onLevel: (rms) => { app.style.setProperty('--lvl', String(Math.min(1, rms * 4))); },
});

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
  await translator.start(settings.device || undefined);
  if (settings.mic === 'ptt') translator.setPaused(true);
  listDevices();
  render();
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
  pip.addEventListener('pagehide', () => { document.body.append(app); $('popout').hidden = false; });
}
if (!('documentPictureInPicture' in window)) $('popout').hidden = true;
// ---- updates: a new deploy changes the hashed script name in index.html ----
const myScript = document.querySelector<HTMLScriptElement>('script[src*="/assets/"]')?.getAttribute('src');
async function checkForUpdate() {
  if (!myScript) return; // dev server
  try {
    const html = await (await fetch('/', { cache: 'no-store' })).text();
    const live = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    const ready = !!live && live !== myScript;
    $('refresh').classList.toggle('update', ready);
    $('refresh').title = ready ? 'A new version is ready: click to reload' : 'Reload to get the latest version';
  } catch { /* offline */ }
}
setInterval(checkForUpdate, 5 * 60_000);
window.addEventListener('focus', () => { void checkForUpdate(); });
void checkForUpdate();

function alertInline(msg: string) {
  note = msg;
  showStatus();
  setTimeout(() => { note = ''; showStatus(); }, 3000);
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
    showStatus();
    if (seg.dataset.key === 'voiceStyle') speaker.stop();
    if (seg.dataset.key === 'mic' && translator.isRunning) translator.setPaused(settings.mic === 'ptt');
  }));
$<HTMLInputElement>('speak').addEventListener('change', (e) => setSpeak((e.target as HTMLInputElement).checked));
$('voice').addEventListener('click', () => setSpeak(!settings.speak));
$<HTMLInputElement>('volume').addEventListener('input', (e) => { settings.volume = Number((e.target as HTMLInputElement).value); applySettings(); });
$('testVoice').addEventListener('click', () => { speaker.stop(); speaker.say('नमस्ते बच्चों, आज हम कुछ नया सीखेंगे।'); });
$<HTMLInputElement>('rom').addEventListener('change', (e) => { settings.rom = (e.target as HTMLInputElement).checked; applySettings(); });
$<HTMLInputElement>('orig').addEventListener('change', (e) => { settings.orig = (e.target as HTMLInputElement).checked; applySettings(); });
$<HTMLSelectElement>('device').addEventListener('change', async (e) => {
  settings.device = (e.target as HTMLSelectElement).value;
  applySettings();
  if (translator.isRunning) { translator.stop(); await translator.start(settings.device || undefined); }
});
$('gear').addEventListener('click', () => { listDevices(); $('settings').hidden = false; });
$('done').addEventListener('click', () => { $('settings').hidden = true; });
$('clear').addEventListener('click', () => { emit({ type: 'clear' }); $('settings').hidden = true; });
$('forget').addEventListener('click', () => { setPass(''); $('forget').textContent = 'Passcode forgotten'; });
$('pause').addEventListener('click', togglePause);
$('popout').addEventListener('click', () => { popOut().catch((e) => alertInline(e.message)); });
$('go').addEventListener('click', go);
$('refresh').addEventListener('click', () => location.reload());
$<HTMLInputElement>('pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
const ptt = $('ptt');
ptt.addEventListener('pointerdown', () => talk(true));
ptt.addEventListener('pointerup', () => talk(false));
ptt.addEventListener('pointerleave', () => talk(false));
bindKeys(document);

let demoPaused = false;
applySettings();
if (demo) {
  $('start').hidden = true;
  setStatus('listening');
  startDemo(emit, () => demoPaused);
  render();
} else {
  setStatus('idle');
  showStart();
}
