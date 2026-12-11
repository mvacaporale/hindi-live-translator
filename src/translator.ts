// Mic capture + two Gemini Live Translate sessions fed the same audio:
// lane "hi" translates whatever is said into Hindi, lane "en" into English.
// With echoTargetLanguage off, each lane stays quiet when it hears its own target language,
// so the lane that answers tells us who spoke (see transcript.ts).
import { GoogleGenAI, type LiveServerMessage, type Session } from '@google/genai';
import { liveConfig } from '../server/liveConfig';
import { offTrack, type Lane, type TranscriptEvent } from './transcript';

export type Status = 'idle' | 'connecting' | 'listening' | 'paused' | 'reconnecting' | 'error';

interface TokenInfo { token: string; model: string }

interface TranslatorHooks {
  getToken(lane: Lane): Promise<TokenInfo>;
  onEvent(ev: TranscriptEvent): void;
  // A line has been quiet for EARLY_MS (no new words, mic quiet) but isn't over yet. The panel uses
  // it to fetch the line's speech early; it may still go on, so nothing is shown or said. Optional.
  onPause?(lane: Lane): void;
  onStatus(s: Status, detail?: string): void;
  onLevel(rms: number): void;
  // A piece of a lane's spoken translation (base64 PCM; mimeType carries the rate). Optional.
  onSpeech?(lane: Lane, data: string, mimeType: string): void;
  // Connection details for the usage log (connects, drops, refreshes). Optional.
  onTrace?(kind: string, data: Record<string, unknown>): void;
}

const SAMPLE_RATE = 16000;
const LANES: Lane[] = ['hi', 'en'];
// Live Translate streams without clear turn ends, so a pause this long ends the caption line.
// The pause is judged by the mic, not only by the transcripts: Gemini's transcripts can stall for
// over a second while someone is still talking, which used to cut their line in two. While the
// mic still hears a voice the line stays open, for up to HOLD_MS without any new words (so a
// noisy room can't hold a line open forever).
export const SILENCE_MS = 1100;
export const HOLD_MS = 4000;
// After this much quiet the line is probably done, so its speech is fetched ahead of the line end.
export const EARLY_MS = 400;
// A 100 ms block counts as voice when it is clearly louder than the room's background noise.
const VOICE_MIN_RMS = 0.01;
const VOICE_OVER_FLOOR = 2.5;
// A Live session remembers all the audio it has heard, and Live Translate gets slower and less
// accurate as that grows. So every few minutes both lanes are swapped for fresh sessions, at a
// moment when nobody is mid-sentence. The replacements are connected first, so nothing is missed.
export const ROTATE_MS = 3 * 60_000;
const ROTATE_CHECK_MS = 5000;
const ROTATE_RETRY_MS = 30_000;
const FRESH_MS = 15_000;
// A replaced session is not closed at once: Live Translate's last words can come a few seconds
// after the line ended, so it is told the audio has ended and its words are still used for this long.
export const DRAIN_MS = 3000;
// Live Translate sometimes goes quiet while the session stays open: no error, no close, just no
// more words back (Google Translate's live mode shows the same thing, often within a minute). So
// each lane is watched: once the mic has heard STALL_VOICE_MS of voice and that lane has sent back
// no words at all (not even what it heard), its session is swapped for a fresh one. Both lanes
// send what they heard whatever the language, so a healthy lane is never quiet that long. If the
// fresh session stays quiet too (music, not speech), the wait doubles each time, up to STALL_MAX_MS.
const STALL_VOICE_MS = 6000;
const STALL_MAX_MS = 60_000;
// A lane that hears the wrong language or loops (see offTrack) is swapped too, at most once per
// OFFTRACK_WAIT_MS at first, the wait doubling while fresh sessions keep getting it wrong.
const OFFTRACK_WAIT_MS = 20_000;
const OFFTRACK_MAX_MS = 2 * 60_000;
const RECENT_CHARS = 300;
const BLOCK_MS = 100; // each mic block is 100 ms of audio
// While the mic is paused (push to talk let go, the panel speaking), sessions get silence instead of
// the mic for up to QUIET_FEED_MS, then the end of the audio stream. Ending the stream at every
// release left sessions answering nothing, or only part, at the next press (push to talk logs,
// 2026-12-11); a steady stream of silence is what normal listening sends between sentences.
export const QUIET_FEED_MS = 60_000;
const LEAD_BLOCKS = 5; // silence sent before the audio starts again (a fresh session hears speech start, not mid-word)
let silent = '';
const SILENT_BLOCK = () => (silent ||= toBase64(new Int16Array(SAMPLE_RATE * BLOCK_MS / 1000).buffer));
// Class Wi-Fi drops connections and sometimes leaves a request hanging, so opening a session is
// given this long, then tried again. The panel only stops (and shows Start again) when a lane
// could not be opened for GIVE_UP_MS, or the start screen's first try fails for START_GIVE_UP_MS.
export const OPEN_TIMEOUT_MS = 12_000;
export const GIVE_UP_MS = 2 * 60_000;
const START_GIVE_UP_MS = 30_000;
const RETRY_MAX_MS = 5000;
const HUNG_MS = 4000; // a connect this old when the network comes back is presumed hung
// Sessions that open but drop again at once, this many times in a minute, also stop the panel.
const MAX_DROPS_PER_MIN = 12;
const DEBUG = new URLSearchParams(location.search).has('debug');

// Collects 100 ms of mic audio, converts it to 16-bit PCM and reports the level.
const WORKLET = `
class Pcm extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(1600); this.n = 0; this.sq = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const v = Math.max(-1, Math.min(1, ch[i]));
      this.sq += v * v;
      this.buf[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      if (this.n === this.buf.length) {
        this.port.postMessage({ pcm: this.buf.buffer, rms: Math.sqrt(this.sq / this.n) }, [this.buf.buffer]);
        this.buf = new Int16Array(1600); this.n = 0; this.sq = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm', Pcm);`;

// close() on a context that is already closed rejects; that is fine here.
function closeCtx(ctx?: AudioContext) {
  try { void Promise.resolve(ctx?.close()).catch(() => {}); } catch { /* already closed */ }
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Opens the mic. A saved mic that is gone (a Bluetooth headset that disconnected, or Android
// handing out new device ids) must not stop the panel: it falls back to the default mic.
// Mic errors get plain words, since they are shown on the start screen.
export async function openMic(deviceId: string | undefined, onFallback: () => void): Promise<MediaStream> {
  const ask = (id?: string) => navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: id ? { exact: id } : undefined,
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  try {
    return await ask(deviceId);
  } catch (e) {
    const name = (e as Error)?.name;
    if (deviceId && name !== 'NotAllowedError' && name !== 'SecurityError') {
      onFallback();
      try { return await ask(); } catch (e2) { throw micError(e2); }
    }
    throw micError(e);
  }
}

function micError(e: unknown): Error {
  const name = (e as Error)?.name;
  const msg = name === 'NotAllowedError' || name === 'SecurityError' ? 'Microphone access was blocked. Allow the mic for this app and try again.'
    : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'No microphone found. Plug one in or pick another mic in Settings.'
    : name === 'NotReadableError' || name === 'AbortError' ? 'The microphone is busy or unavailable. Close other apps using it, or pick another mic in Settings.'
    : (e as Error)?.message || String(e);
  return Object.assign(new Error(msg), { name });
}

export class Translator {
  private ctx?: AudioContext;
  private stream?: MediaStream;
  private sessions: Partial<Record<Lane, Session>> = {};
  private stopped = true;
  private paused = false;
  private spoke = new WeakSet<Session>(); // sessions sent audio since their last end of stream
  private lastReal = new WeakMap<Session, number>(); // when each session last got mic audio
  private ended = false; // a quiet stretch outlasted QUIET_FEED_MS and the stream was ended
  private held = false; // not listening while the panel speaks, without changing the status
  private deaf: Partial<Record<Lane, boolean>> = {}; // one lane not listening (see holdLane)
  private failures: number[] = [];
  private silence: Partial<Record<Lane, ReturnType<typeof setTimeout>>> = {};
  private early: Partial<Record<Lane, ReturnType<typeof setTimeout>>> = {};
  private lastWords: Partial<Record<Lane, number>> = {}; // when each lane last sent words
  private lastVoice = 0; // when the mic last heard a voice
  private noiseFloor = VOICE_MIN_RMS;
  private fresh: Partial<Record<Lane, Session>> = {}; // connected replacements waiting for a quiet moment
  private draining: Partial<Record<Lane, Session>> = {}; // replaced sessions finishing their last words
  private drainTimers = new Set<ReturnType<typeof setTimeout>>();
  private rotateAt = 0; // when the sessions are next due to be replaced
  private openedAt: Record<Lane, number> = { hi: 0, en: 0 }; // when each lane's current session opened
  private rotating = false;
  private rotateTimer?: ReturnType<typeof setInterval>;
  private unanswered: Record<Lane, number> = { hi: 0, en: 0 }; // ms of voice since the lane last sent words
  private stallLimit: Record<Lane, number> = { hi: STALL_VOICE_MS, en: STALL_VOICE_MS };
  private reviving: Partial<Record<Lane, boolean>> = {};
  private recent: Record<Lane, string> = { hi: '', en: '' }; // the last words each lane heard
  private offTrackWait: Record<Lane, number> = { hi: OFFTRACK_WAIT_MS, en: OFFTRACK_WAIT_MS };
  private offTrackAt: Record<Lane, number> = { hi: 0, en: 0 }; // when a lane was last swapped for it
  private wokeAt = 0; // when retryNow() last ran; the give-up clock restarts from there
  private wake = new Set<() => void>(); // retry waits that end early when the network comes back
  // Bumped by every start() and stop(). Each async step remembers the run it belongs to, so a
  // connect, reconnect or refresh that finishes after a stop (or after a restart with another mic)
  // closes what it opened instead of mixing it into the new run.
  private run = 0;

  constructor(private hooks: TranslatorHooks) {}

  async start(deviceId?: string) {
    if (!this.stopped) this.stop(); // a restart (another mic) ends the old run first
    const run = ++this.run;
    this.stopped = false;
    this.paused = false;
    this.held = false;
    this.deaf = {};
    this.failures = [];
    this.wokeAt = 0;
    for (const l of LANES) {
      this.unanswered[l] = 0;
      this.stallLimit[l] = STALL_VOICE_MS;
      this.recent[l] = '';
      this.offTrackWait[l] = OFFTRACK_WAIT_MS;
      this.offTrackAt[l] = 0;
    }
    this.hooks.onStatus('connecting');
    // The mic and audio context are only handed over once this run is still the current one:
    // a stop (or another start) while the mic prompt was open must not leave the mic on.
    let stream: MediaStream | undefined, ctx: AudioContext | undefined;
    const release = () => { stream?.getTracks().forEach((t) => t.stop()); closeCtx(ctx); };
    try {
      stream = await openMic(deviceId, () => this.trace('mic_fallback', { device: deviceId }));
      if (this.gone(run)) return release();
      ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      if (this.gone(run)) return release();
      this.stream = stream;
      this.ctx = ctx;
      const node = new AudioWorkletNode(ctx, 'pcm');
      node.port.onmessage = (e) => this.onAudio(e.data.pcm, e.data.rms);
      ctx.createMediaStreamSource(stream).connect(node);
      await Promise.all(LANES.map((l) => this.connect(l, START_GIVE_UP_MS, run)));
      if (this.gone(run)) return;
      this.rotateAt = Date.now() + ROTATE_MS;
      this.rotateTimer = setInterval(() => void this.rotate(), ROTATE_CHECK_MS);
      this.hooks.onStatus('listening');
    } catch (e) {
      release();
      if (this.gone(run)) return; // stopped or restarted meanwhile: that run reports its own status
      this.stop();
      this.hooks.onStatus('error', (e as Error).message || String(e));
    }
  }

  private gone(run: number) { return this.stopped || run !== this.run; }

  // Stop sending audio while the panel speaks; Gemini still finishes what it already heard.
  // Swaps both sessions for fresh ones now (at the next pause) instead of waiting for ROTATE_MS.
  // Sessions under FRESH_MS old are already fresh (New chat right after Start), so they are kept:
  // swapping them would only risk cutting into the first sentence.
  // `force` swaps them anyway: after the app was off screen they may be open but no longer working.
  freshStart(force = false) {
    if (!force && LANES.every((l) => this.sessions[l] && Date.now() - this.openedAt[l] < FRESH_MS)) return;
    this.rotateAt = Date.now(); // a lane that opens after this (a reconnect) is fresh already
    void this.rotate();
  }

  hold(on: boolean) {
    if (on === this.held) return;
    this.held = on;
    if (!on) this.afterQuiet();
  }

  // Stops sending audio to one lane only. While the Gemini voice speaks Hindi over the room during
  // an English line, the into-English lane would otherwise translate that voice back into English.
  holdLane(lane: Lane, on: boolean) {
    if (!!this.deaf[lane] === on) return;
    this.deaf[lane] = on;
    if (!on) this.afterQuiet();
  }

  setPaused(p: boolean) {
    if (this.stopped || p === this.paused) return;
    this.paused = p;
    if (!p) this.afterQuiet();
    // Resuming while a lane is still reconnecting says so, rather than "Listening".
    this.hooks.onStatus(p ? 'paused' : LANES.every((l) => this.sessions[l]) ? 'listening' : 'reconnecting');
  }

  get isPaused() { return this.paused; }
  get isRunning() { return !this.stopped; }
  get micLabel() { return this.stream?.getAudioTracks()[0]?.label ?? ''; }

  stop() {
    this.stopped = true;
    this.run++;
    this.rotating = false;
    this.reviving = {};
    for (const t of [...Object.values(this.silence), ...Object.values(this.early)]) clearTimeout(t);
    this.silence = {};
    this.early = {};
    clearInterval(this.rotateTimer);
    for (const t of this.drainTimers) clearTimeout(t);
    this.drainTimers.clear();
    for (const s of [...Object.values(this.sessions), ...Object.values(this.fresh), ...Object.values(this.draining)]) s?.close();
    this.sessions = {};
    this.fresh = {};
    this.draining = {};
    this.stream?.getTracks().forEach((t) => t.stop());
    closeCtx(this.ctx);
    this.ctx = undefined;
    this.stream = undefined;
    for (const end of [...this.wake]) end(); // reconnect waits end now and see they are stopped
    this.hooks.onLevel(0);
  }

  // Silence for a session while its lane isn't listening; after QUIET_FEED_MS of it, the end of the
  // stream. A session that has had no audio since its last end gets nothing (an end sent before any
  // audio left those sessions answering nothing at all, Pixel 6 log 2026-12-11).
  private feedQuiet(s: Session) {
    if (!this.spoke.has(s)) return;
    if (Date.now() - (this.lastReal.get(s) ?? 0) < QUIET_FEED_MS) {
      s.sendRealtimeInput({ audio: { data: SILENT_BLOCK(), mimeType: `audio/pcm;rate=${SAMPLE_RATE}` } });
      return;
    }
    this.spoke.delete(s);
    s.sendRealtimeInput({ audioStreamEnd: true });
    this.ended = true;
  }

  // Listening again after a quiet stretch that ended the stream: those sessions may not answer
  // properly any more, so they are swapped for fresh ones at the next pause.
  private afterQuiet() {
    if (!this.ended || this.paused || this.held) return;
    this.ended = false;
    this.freshStart(true);
  }

  private onAudio(pcm: ArrayBuffer, rms: number) {
    if (this.paused || this.held) {
      this.hooks.onLevel(0);
      for (const l of LANES) { const ss = this.sessions[l]; if (ss) this.feedQuiet(ss); }
      return;
    }
    this.hooks.onLevel(rms);
    // The floor follows the quietest recent level: it drops at once and creeps back up slowly.
    this.noiseFloor = Math.max(VOICE_MIN_RMS / 4, Math.min(rms, this.noiseFloor * 1.01));
    if (rms > Math.max(VOICE_MIN_RMS, this.noiseFloor * VOICE_OVER_FLOOR)) {
      this.lastVoice = Date.now();
      for (const l of LANES) {
        if (!this.sessions[l] || this.reviving[l] || this.deaf[l]) continue;
        this.unanswered[l] += BLOCK_MS;
        if (this.unanswered[l] >= this.stallLimit[l]) {
          this.trace('stall', { lane: l, voiceMs: this.unanswered[l] });
          void this.revive(l, true);
        }
      }
    }
    const data = toBase64(pcm);
    for (const l of LANES) {
      const s = this.sessions[l];
      if (!s) continue;
      if (this.deaf[l]) { this.feedQuiet(s); continue; }
      // Audio starting again (push to talk pressed): a little silence first, so the first word
      // isn't clipped while the session's voice detection catches up.
      if (!this.spoke.has(s)) {
        this.spoke.add(s);
        for (let i = 0; i < LEAD_BLOCKS; i++) s.sendRealtimeInput({ audio: { data: SILENT_BLOCK(), mimeType: `audio/pcm;rate=${SAMPLE_RATE}` } });
      }
      s.sendRealtimeInput({ audio: { data, mimeType: `audio/pcm;rate=${SAMPLE_RATE}` } });
      this.lastReal.set(s, Date.now());
    }
  }

  // Opens the lane's session, trying again on network trouble until `giveUpMs` has passed.
  // Errors marked `fatal` (wrong passcode, server not set up) are not retried.
  private async connect(lane: Lane, giveUpMs: number, run: number) {
    const t0 = Date.now();
    for (let tries = 1; ; tries++) {
      try {
        const s = await this.open(lane);
        if (this.gone(run)) s.close();
        else { this.sessions[lane] = s; this.openedAt[lane] = Date.now(); }
        return;
      } catch (e) {
        if (this.gone(run)) return;
        const wait = Date.now() - this.wokeAt < 1000 ? 0 : Math.min(1000 * tries, RETRY_MAX_MS);
        if ((e as { fatal?: boolean }).fatal || Date.now() - Math.max(t0, this.wokeAt) + wait > giveUpMs) throw e;
        this.trace('retry', { lane, tries, message: (e as Error).message });
        await this.sleep(wait);
        if (this.gone(run)) return;
      }
    }
  }

  // Waits `ms`, or less if retryNow() is called (the network came back, the app is on screen again).
  private sleep(ms: number): Promise<void> {
    return new Promise((done) => {
      const end = () => { clearTimeout(timer); this.wake.delete(end); done(); };
      const timer = setTimeout(end, ms);
      this.wake.add(end);
    });
  }

  // Ends any reconnect wait now. Called when the browser is back online or the app comes back to
  // the screen: a phone app in the background has its timers slowed, so waits there run long.
  retryNow() {
    if (this.stopped) return;
    this.wokeAt = Date.now();
    if (!this.wake.size) return;
    this.trace('retry_now', { waiting: this.wake.size });
    for (const end of [...this.wake]) end();
  }

  private trace(kind: string, data: Record<string, unknown> = {}) {
    try { this.hooks.onTrace?.(kind, data); } catch { /* logging never breaks listening */ }
  }

  // A request that hangs (seen in class: 83 s) is given up on; if it answers later, it is closed.
  // One that has been hanging a while is also given up on at once by retryNow(), so a fresh try
  // starts as soon as the network is back. The error says which step hung, for the usage log.
  private open(lane: Lane): Promise<Session> {
    return new Promise<Session>((done, fail) => {
      let late = false;
      const step = { at: 'token' };
      const t0 = Date.now();
      const giveUp = () => {
        if (late) return;
        late = true;
        clearTimeout(timer);
        this.wake.delete(onWake);
        fail(new Error(`Connecting took too long (${step.at})`));
      };
      const onWake = () => { if (Date.now() - t0 >= HUNG_MS) giveUp(); };
      const timer = setTimeout(giveUp, OPEN_TIMEOUT_MS);
      this.wake.add(onWake);
      const settle = () => { clearTimeout(timer); this.wake.delete(onWake); };
      this.openNow(lane, step).then(
        (s) => {
          settle();
          // A late one was already given up on and is closed unused; logged apart so it isn't
          // mistaken for a connect that took that long and was used.
          this.trace(late ? 'connect_late' : 'connect', { lane, ms: Date.now() - t0 });
          if (late) s.close(); else done(s);
        },
        (e) => { settle(); if (!late) fail(e); },
      );
    });
  }

  private async openNow(lane: Lane, step: { at: string }): Promise<Session> {
    const { token, model } = await this.hooks.getToken(lane);
    step.at = 'session';
    const ai = new GoogleGenAI({ apiKey: token, httpOptions: { apiVersion: 'v1alpha' } });
    let session: Session | undefined;
    session = await ai.live.connect({
      model,
      config: liveConfig(lane), // must match what the token locked in
      callbacks: {
        onmessage: (m: LiveServerMessage) => session && this.onMessage(lane, session, m),
        onerror: (e: ErrorEvent) => console.warn(`[${lane}] error`, e.message),
        onclose: (e: CloseEvent) => session && this.onClose(lane, session, e),
      },
    });
    return session;
  }

  // Replaces the sessions once they are due. Runs every few seconds and after each line, and
  // only swaps while no line is in progress on either lane. A lane whose session opened after the
  // refresh was due (it reconnected meanwhile) is fresh already and is left alone.
  private async rotate() {
    if (this.stopped || this.rotating || Date.now() < this.rotateAt) return;
    if (LANES.some((l) => !this.sessions[l])) return; // a lane is reconnecting
    const due = LANES.filter((l) => this.openedAt[l] < this.rotateAt);
    if (!due.length) { this.rotateAt = Math.min(...LANES.map((l) => this.openedAt[l])) + ROTATE_MS; return; }
    const run = this.run;
    this.rotating = true;
    try {
      await Promise.all(due.map(async (l) => {
        if (this.fresh[l]) return;
        const s = await this.open(l);
        if (this.gone(run)) s.close();
        else this.fresh[l] = s;
      }));
    } catch (e) {
      if (this.gone(run)) return;
      console.warn('Could not refresh the sessions; keeping the current ones', e);
      this.trace('refresh_failed', { message: (e as Error).message });
      this.rotateAt = Date.now() + ROTATE_RETRY_MS;
    }
    if (this.gone(run)) return;
    this.rotating = false;
    const quiet = !Object.keys(this.silence).length;
    if (!quiet || due.some((l) => !this.fresh[l] || !this.sessions[l])) return;
    for (const l of due) {
      const old = this.sessions[l];
      this.sessions[l] = this.fresh[l];
      this.openedAt[l] = Date.now();
      delete this.fresh[l];
      this.unanswered[l] = 0;
      if (old) this.drain(l, old);
    }
    this.rotateAt = Date.now() + ROTATE_MS;
    this.trace('refresh');
    if (DEBUG) console.log('sessions refreshed');
  }

  // Lets a replaced session finish: no more audio, its last words still count, closed after DRAIN_MS.
  private drain(lane: Lane, old: Session) {
    this.draining[lane]?.close();
    this.draining[lane] = old;
    try { old.sendRealtimeInput({ audioStreamEnd: true }); } catch { /* already closing */ }
    const timer = setTimeout(() => {
      this.drainTimers.delete(timer);
      if (this.draining[lane] === old) delete this.draining[lane];
      old.close();
    }, DRAIN_MS);
    this.drainTimers.add(timer);
  }

  // Swaps a lane that stopped answering for a fresh session (a waiting replacement if there is one).
  private async revive(lane: Lane, stalled: boolean) {
    const run = this.run;
    this.reviving[lane] = true;
    try {
      const s = this.fresh[lane] ?? await this.open(lane);
      if (this.fresh[lane] === s) delete this.fresh[lane];
      const old = this.sessions[lane];
      if (this.gone(run) || !old) { s.close(); return; } // stopped, or it dropped and is reconnecting
      this.sessions[lane] = s;
      this.openedAt[lane] = Date.now();
      old.close();
      this.endLine(lane);
      this.recent[lane] = '';
      if (stalled) this.stallLimit[lane] = Math.min(this.stallLimit[lane] * 2, STALL_MAX_MS);
    } catch (e) {
      if (!this.gone(run)) this.trace(stalled ? 'stall_failed' : 'offtrack_failed', { lane, message: (e as Error).message }); // try again later
    } finally {
      if (run === this.run) {
        this.unanswered[lane] = 0;
        this.reviving[lane] = false;
      }
    }
  }

  private onMessage(lane: Lane, session: Session, m: LiveServerMessage) {
    if (m.goAway) session.close(); // server is about to end it; reconnect (or replace) now
    // A replaced session still finishing its last words counts as the lane, but its words say
    // nothing about whether the new session is working.
    const current = this.sessions[lane] === session;
    if (!current && this.draining[lane] !== session) return;
    if (DEBUG) console.log(`[${lane}]`, JSON.stringify({ ...m, serverContent: { ...m.serverContent, modelTurn: undefined } }));
    const c = m.serverContent;
    const heard = c?.inputTranscription?.text, said = c?.outputTranscription?.text;
    if (current && (heard || said)) { this.unanswered[lane] = 0; this.stallLimit[lane] = STALL_VOICE_MS; }
    if (heard) {
      this.hooks.onEvent({ type: 'input', lane, text: heard });
      if (current) this.checkTrack(lane, heard);
    }
    if (said) this.hooks.onEvent({ type: 'output', lane, text: said });
    for (const part of c?.modelTurn?.parts ?? []) {
      const a = part.inlineData;
      if (a?.data && a.mimeType?.startsWith('audio/')) {
        try { this.hooks.onSpeech?.(lane, a.data, a.mimeType); } catch { /* voice must never break captions */ }
      }
    }
    if (c?.turnComplete) this.endLine(lane);
    else if (heard || said) {
      this.lastWords[lane] = Date.now();
      this.waitForPause(lane, SILENCE_MS);
      this.waitForEarlyPause(lane, EARLY_MS);
    }
  }

  // Swaps a lane whose recent words are in the wrong language or looping, unless it was swapped
  // for that recently; a lane back on track starts again from the shortest wait.
  private checkTrack(lane: Lane, heard: string) {
    const recent = (this.recent[lane] + heard).slice(-RECENT_CHARS);
    this.recent[lane] = recent;
    const why = offTrack(recent);
    if (!why) {
      if (recent.length >= RECENT_CHARS / 2) { this.offTrackWait[lane] = OFFTRACK_WAIT_MS; this.offTrackAt[lane] = 0; }
      return;
    }
    const now = Date.now();
    if (this.reviving[lane]) return;
    if (this.offTrackAt[lane]) {
      if (now - this.offTrackAt[lane] < this.offTrackWait[lane]) return;
      this.offTrackWait[lane] = Math.min(this.offTrackWait[lane] * 2, OFFTRACK_MAX_MS);
    }
    this.offTrackAt[lane] = now;
    this.trace('offtrack', { lane, why, heard: recent.slice(-80) });
    void this.revive(lane, false);
  }

  // Calls onPause once the line has had EARLY_MS without words or voice, if it is still open.
  private waitForEarlyPause(lane: Lane, ms: number) {
    clearTimeout(this.early[lane]);
    this.early[lane] = setTimeout(() => {
      delete this.early[lane];
      if (!this.silence[lane]) return; // already ended
      const voiceLeft = this.lastVoice + EARLY_MS - Date.now();
      if (voiceLeft > 0) this.waitForEarlyPause(lane, voiceLeft);
      else this.hooks.onPause?.(lane);
    }, ms);
  }

  // Ends the line once nobody has spoken for SILENCE_MS, checked against the mic as well as the words.
  private waitForPause(lane: Lane, ms: number) {
    clearTimeout(this.silence[lane]);
    this.silence[lane] = setTimeout(() => {
      const now = Date.now();
      const voiceLeft = this.lastVoice + SILENCE_MS - now;
      const holdLeft = (this.lastWords[lane] ?? 0) + HOLD_MS - now;
      if (voiceLeft > 0 && holdLeft > 0) this.waitForPause(lane, Math.min(voiceLeft, holdLeft));
      else this.endLine(lane);
    }, ms);
  }

  private endLine(lane: Lane) {
    clearTimeout(this.silence[lane]);
    delete this.silence[lane];
    clearTimeout(this.early[lane]);
    delete this.early[lane];
    this.hooks.onEvent({ type: 'turn', lane });
    void this.rotate();
  }

  private async onClose(lane: Lane, session: Session, e: CloseEvent) {
    if (this.fresh[lane] === session) delete this.fresh[lane]; // a replacement died while waiting
    if (this.draining[lane] === session) delete this.draining[lane];
    if (this.stopped || this.sessions[lane] !== session) return;
    const run = this.run;
    delete this.sessions[lane];
    this.trace('drop', { lane, code: e.code, reason: e.reason });
    this.hooks.onEvent({ type: 'turn', lane });
    const now = Date.now();
    this.failures = [...this.failures.filter((t) => now - t < 60_000), now];
    if (this.failures.length > MAX_DROPS_PER_MIN) {
      this.stop();
      this.hooks.onStatus('error', `Connection keeps dropping (${e.reason || e.code}).`);
      return;
    }
    this.hooks.onStatus('reconnecting');
    await this.sleep(Math.min(500 * this.failures.length, RETRY_MAX_MS));
    if (this.gone(run)) return;
    try {
      await this.connect(lane, GIVE_UP_MS, run);
      if (this.gone(run)) return;
      this.unanswered[lane] = 0;
      if (LANES.some((l) => !this.sessions[l])) return; // the other lane is still coming back
      this.hooks.onStatus(this.paused ? 'paused' : 'listening');
    } catch (err) {
      if (this.gone(run)) return;
      this.stop();
      this.hooks.onStatus('error', (err as Error).message);
    }
  }
}
