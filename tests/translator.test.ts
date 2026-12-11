import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptEvent } from '../src/transcript';

// A stand-in for the Gemini Live SDK: every connect() makes a session we can inspect and drive.
interface FakeSession {
  lane: string;
  id: number;
  closed: boolean;
  audio: number; // audio chunks received (mic blocks)
  silence: number; // silent blocks the translator added around pauses
  ends: number; // audioStreamEnd messages
  callbacks: { onmessage(m: object): void; onclose(e: object): void };
  sendRealtimeInput(input: { audio?: { data: string }; audioStreamEnd?: boolean }): void;
  close(): void;
}
const made: FakeSession[] = [];
let failConnect = false;
let hangConnect = false;
let hangUntil: Promise<void> | null = null;

vi.mock('@google/genai', async (original) => ({
  ...(await original<typeof import('@google/genai')>()),
  GoogleGenAI: class {
    live = {
      connect: async ({ config, callbacks }: { config: { translationConfig: { targetLanguageCode: string } }; callbacks: FakeSession['callbacks'] }) => {
        if (hangConnect) await new Promise(() => {});
        if (hangUntil) await hangUntil;
        if (failConnect) throw new Error('no network');
        const s: FakeSession = {
          lane: config.translationConfig.targetLanguageCode,
          id: made.length,
          closed: false,
          audio: 0,
          silence: 0,
          ends: 0,
          callbacks,
          sendRealtimeInput(input) {
            if (input.audio) { if (/^A{100,}/.test(input.audio.data)) this.silence++; else this.audio++; }
            if (input.audioStreamEnd) this.ends++;
          },
          close() { if (!this.closed) { this.closed = true; callbacks.onclose({ code: 1000, reason: '' }); } },
        };
        made.push(s);
        return s;
      },
    };
  },
}));

let sendMic: () => void = () => {};
let micRms = 0.1;
const open = () => made.filter((s) => !s.closed);
const says = (s: FakeSession, text: string) => s.callbacks.onmessage({ serverContent: { outputTranscription: { text } } });

async function startTranslator() {
  const { Translator, ROTATE_MS, SILENCE_MS, HOLD_MS, EARLY_MS, OPEN_TIMEOUT_MS, GIVE_UP_MS, DRAIN_MS, QUIET_FEED_MS } = await import('../src/translator');
  const pauses: string[] = [];
  const events: TranscriptEvent[] = [];
  const status: string[] = [];
  const traces: string[] = [];
  const speech: string[] = [];
  const t = new Translator({
    onSpeech: (lane, data, mime) => speech.push(`${lane}:${data}:${mime}`),
    onTrace: (k) => traces.push(k),
    getToken: async () => ({ token: 't', model: 'm' }),
    onEvent: (e) => events.push(e),
    onPause: (lane) => pauses.push(lane),
    onStatus: (s) => status.push(s),
    onLevel: () => {},
  });
  await t.start();
  return { t, events, status, traces, pauses, speech, ROTATE_MS, SILENCE_MS, HOLD_MS, EARLY_MS, OPEN_TIMEOUT_MS, GIVE_UP_MS, DRAIN_MS, QUIET_FEED_MS };
}

describe('Translator session refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    made.length = 0;
    failConnect = false;
    hangConnect = false;
    hangUntil = null;
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
    vi.stubGlobal('AudioContext', class {
      audioWorklet = { addModule: async () => {} };
      createMediaStreamSource() { return { connect() {} }; }
      close() {}
    });
    vi.stubGlobal('AudioWorkletNode', class {
      port: { onmessage?: (e: { data: { pcm: ArrayBuffer; rms: number } }) => void } = {};
      constructor() { sendMic = () => this.port.onmessage?.({ data: { pcm: new ArrayBuffer(8), rms: micRms } }); }
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:worklet');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('keeps the same two sessions until they are due', async () => {
    const { ROTATE_MS } = await startTranslator();
    await vi.advanceTimersByTimeAsync(ROTATE_MS - 10_000);
    expect(made.map((s) => s.lane).sort()).toEqual(['en', 'hi']);
  });

  it('swaps both lanes for fresh sessions when due, without a reconnect', async () => {
    const { status, events, traces, ROTATE_MS } = await startTranslator();
    const first = [...made];
    await vi.advanceTimersByTimeAsync(ROTATE_MS + 10_000);
    expect(traces).toEqual(['connect', 'connect', 'connect', 'connect', 'refresh']); // for the usage log
    expect(first.every((s) => s.closed)).toBe(true);
    expect(open().map((s) => s.lane).sort()).toEqual(['en', 'hi']);
    expect(status).toEqual(['connecting', 'listening']); // never "reconnecting"
    expect(events).toEqual([]);
    sendMic();
    expect(open().map((s) => s.audio)).toEqual([1, 1]);
    expect(first.map((s) => s.audio)).toEqual([0, 0]);
  });

  it('waits for the line in progress to end before swapping', async () => {
    const { events, ROTATE_MS, SILENCE_MS, DRAIN_MS } = await startTranslator();
    const hi = made.find((s) => s.lane === 'hi')!;
    await vi.advanceTimersByTimeAsync(ROTATE_MS - 500);
    // Someone keeps talking across the moment the swap is due.
    for (let i = 0; i < 20; i++) {
      says(hi, ' शब्द');
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(hi.closed).toBe(false);
    expect(events.filter((e) => e.type === 'output')).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 100);
    expect(events.at(-1)).toEqual({ type: 'turn', lane: 'hi' });
    await vi.advanceTimersByTimeAsync(DRAIN_MS);
    expect(hi.closed).toBe(true);
    expect(open().map((s) => s.lane).sort()).toEqual(['en', 'hi']);
  });

  it('keeps a line open while the mic still hears a voice, but not forever', async () => {
    const { events, SILENCE_MS, HOLD_MS } = await startTranslator();
    const hi = made.find((s) => s.lane === 'hi')!;
    micRms = 0.005; // quiet room sets the noise floor
    for (let i = 0; i < 10; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    says(hi, 'शब्द');
    micRms = 0.1; // still talking, but no new words come back for a while
    for (let i = 0; i < 20; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    expect(events.filter((e) => e.type === 'turn')).toHaveLength(0);
    for (let i = 0; i < (HOLD_MS - 2000) / 100 + 2; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    expect(events.filter((e) => e.type === 'turn')).toHaveLength(1); // HOLD_MS without words ends it
    micRms = 0.005;
    says(hi, 'और');
    for (let i = 0; i < SILENCE_MS / 100 + 2; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    expect(events.filter((e) => e.type === 'turn')).toHaveLength(2); // a real pause ends it on time
    micRms = 0.1;
  });

  it('signals a short pause before the line ends, so speech can be fetched early', async () => {
    const { events, pauses, EARLY_MS, SILENCE_MS } = await startTranslator();
    const hi = made.find((s) => s.lane === 'hi')!;
    micRms = 0.005;
    for (let i = 0; i < 10; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    says(hi, 'शब्द');
    micRms = 0.1; // still talking: no early pause yet
    for (let i = 0; i < 8; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    expect(pauses).toEqual([]);
    micRms = 0.005;
    for (let i = 0; i < EARLY_MS / 100 + 1; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    expect(pauses).toEqual(['hi']);
    expect(events.filter((e) => e.type === 'turn')).toHaveLength(0); // the line is still open
    for (let i = 0; i < SILENCE_MS / 100 + 1; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    expect(events.filter((e) => e.type === 'turn')).toHaveLength(1);
    expect(pauses).toEqual(['hi']); // once per pause, none after the line ended
  });

  it('swaps in fresh sessions straight away for a new chat', async () => {
    const { t, DRAIN_MS } = await startTranslator();
    await vi.advanceTimersByTimeAsync(20_000);
    const first = [...made];
    t.freshStart();
    await vi.advanceTimersByTimeAsync(100 + DRAIN_MS);
    expect(first.every((s) => s.closed)).toBe(true);
    expect(open().map((s) => s.lane).sort()).toEqual(['en', 'hi']);
  });

  it('keeps sessions that just opened when New chat is pressed right after Start (log 2026-12-10)', async () => {
    const { t, traces } = await startTranslator();
    t.freshStart();
    await vi.advanceTimersByTimeAsync(100);
    expect(made).toHaveLength(2);
    expect(traces).not.toContain('refresh');
  });

  it('keeps sessions that a reconnect just opened when New chat is pressed (log 2026-12-10 11:23)', async () => {
    const { t, traces } = await startTranslator();
    await vi.advanceTimersByTimeAsync(60_000);
    made.forEach(drop);
    await vi.advanceTimersByTimeAsync(2000); // both lanes back
    expect(open()).toHaveLength(2);
    t.freshStart();
    await vi.advanceTimersByTimeAsync(100);
    expect(made).toHaveLength(4);
    expect(traces).not.toContain('refresh');
    t.freshStart(true); // back from the app being off screen: swap them anyway
    await vi.advanceTimersByTimeAsync(100);
    expect(made).toHaveLength(6);
    expect(traces).toContain('refresh');
  });

  it('logs a connect that arrives after it was given up on apart from real connects', async () => {
    const { traces, OPEN_TIMEOUT_MS } = await startTranslator();
    let release: () => void = () => {};
    hangUntil = new Promise((r) => { release = () => r(); });
    made.forEach(drop);
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS + 500);
    hangUntil = null;
    release();
    await vi.advanceTimersByTimeAsync(3000);
    expect(traces).toContain('connect_late');
    expect(open().map((s) => s.lane).sort()).toEqual(['en', 'hi']);
  });

  it('does not restart the into-Hindi lane for hearing the class in Gujarati letters', async () => {
    const { traces } = await startTranslator();
    const hi = made.find((s) => s.lane === 'hi')!;
    hears(hi, ' તો અબ આપ સમય ત્યાં જઈ રહ્યા છે અત્યારે અત્યારે આપણે કોઈ કોન્વર્ઝેશન પહેલા જેટલા લાગી રહ્યા છે');
    await vi.advanceTimersByTimeAsync(0);
    expect(traces).not.toContain('offtrack');
    expect(hi.closed).toBe(false);
  });

  it('still uses the last words a replaced session sends just after the swap', async () => {
    const { t, events, DRAIN_MS, SILENCE_MS } = await startTranslator();
    await vi.advanceTimersByTimeAsync(20_000);
    const hi = made.find((s) => s.lane === 'hi')!;
    says(hi, 'पहली बात');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 100); // line ends on the pause
    t.freshStart(); // New chat (or the 3-minute refresh) right then
    await vi.advanceTimersByTimeAsync(100);
    expect(open()).toHaveLength(4); // old ones still finishing
    sendMic();
    expect(hi.audio).toBe(0); // but they get no more audio
    says(hi, ' और आखिरी शब्द'); // Live Translate's late tail
    expect(events.filter((e) => e.type === 'output').map((e) => (e as { text: string }).text)).toEqual(['पहली बात', ' और आखिरी शब्द']);
    await vi.advanceTimersByTimeAsync(DRAIN_MS);
    expect(hi.closed).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'turn', lane: 'hi' }); // the tail became a finished line
    expect(open()).toHaveLength(2);
  });

  it('does not replace a lane again that reconnected after the refresh was asked for', async () => {
    const { t, traces } = await startTranslator();
    await vi.advanceTimersByTimeAsync(60_000);
    let release!: () => void;
    hangUntil = new Promise((r) => { release = r; });
    drop(made.find((s) => s.lane === 'en')!); // en is reconnecting (slowly) when the app comes back
    await vi.advanceTimersByTimeAsync(600);
    hangUntil = null;
    t.freshStart(true);
    release();
    await vi.advanceTimersByTimeAsync(6000); // en back; the next refresh check runs
    expect(traces.filter((k) => k === 'refresh')).toHaveLength(1);
    const lanes = made.map((s) => s.lane);
    expect(lanes.filter((l) => l === 'en')).toHaveLength(2); // first + the reconnect, no third
    expect(lanes.filter((l) => l === 'hi')).toHaveLength(2); // first + its replacement
  });

  it('ignores anything a replaced session sends once it has had its few seconds', async () => {
    const { events, ROTATE_MS } = await startTranslator();
    const old = made[0];
    await vi.advanceTimersByTimeAsync(ROTATE_MS + 10_000);
    says(old, 'late');
    expect(events).toEqual([]);
  });

  it('keeps the current sessions when fresh ones cannot be opened, and tries again later', async () => {
    const { status, ROTATE_MS } = await startTranslator();
    const first = [...made];
    failConnect = true;
    await vi.advanceTimersByTimeAsync(ROTATE_MS + 10_000);
    expect(first.every((s) => !s.closed)).toBe(true);
    expect(status).toEqual(['connecting', 'listening']);
    failConnect = false;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(first.every((s) => s.closed)).toBe(true);
    expect(open()).toHaveLength(2);
  });

  it('stop() closes everything, including replacements still waiting', async () => {
    const { t, ROTATE_MS } = await startTranslator();
    says(made[0], 'talking');
    await vi.advanceTimersByTimeAsync(ROTATE_MS - 300);
    for (let i = 0; i < 14; i++) { says(made[0], ' on'); await vi.advanceTimersByTimeAsync(500); }
    expect(made).toHaveLength(4); // replacements connected and waiting
    t.stop();
    expect(open()).toEqual([]);
    await vi.advanceTimersByTimeAsync(ROTATE_MS * 2);
    expect(made).toHaveLength(4);
  });

  const WORDS = 'the class reads a short story about rivers and mountains then we talk about what each kid liked best'.split(' ');
  const hears = (s: FakeSession, text: string) => s.callbacks.onmessage({ serverContent: { inputTranscription: { text } } });
  // `ms` of voice, as speech: a short gap after every 400 ms keeps the room's noise floor low.
  async function talk(ms: number, answer = true, lanes = ['hi', 'en']) {
    for (let i = 0; i < ms / 100; i++) {
      sendMic();
      if (answer && i % 10 === 0) open().filter((s) => lanes.includes(s.lane)).forEach((s) => hears(s, ` ${WORDS[i / 10 % WORDS.length]}`));
      await vi.advanceTimersByTimeAsync(100);
      if (i % 4 === 3) { micRms = 0.003; sendMic(); micRms = 0.1; await vi.advanceTimersByTimeAsync(100); }
    }
  }

  it('leaves lanes alone while they keep answering', async () => {
    const { traces } = await startTranslator();
    await talk(30_000);
    expect(made).toHaveLength(2);
    expect(traces).not.toContain('stall');
  });

  it('swaps a lane that goes quiet while someone is talking, and only that lane', async () => {
    const { events, traces, status } = await startTranslator();
    const [hi, en] = ['hi', 'en'].map((l) => made.find((s) => s.lane === l)!);
    await talk(8000, true, ['en']); // en answers, hi has stalled
    expect(traces).toContain('stall');
    expect(hi.closed).toBe(true);
    expect(en.closed).toBe(false);
    const hi2 = open().find((s) => s.lane === 'hi')!;
    expect(hi2).toBeDefined();
    expect(events).toContainEqual({ type: 'turn', lane: 'hi' });
    expect(status).toEqual(['connecting', 'listening']); // no "reconnecting" flash
    const before = hi2.audio;
    sendMic();
    expect(hi2.audio).toBe(before + 1);
    says(hi2, 'नमस्ते');
    expect(events.at(-1)).toEqual({ type: 'output', lane: 'hi', text: 'नमस्ते' });
  });

  it('push to talk: silence while released, never an end of stream before any audio', async () => {
    const { t } = await startTranslator();
    t.setPaused(true); // push to talk starts paused, right after connecting
    const [hi, en] = open();
    sendMic(); sendMic();
    expect([hi.ends, hi.silence, hi.audio, en.ends]).toEqual([0, 0, 0, 0]); // nothing heard yet: nothing sent
    t.setPaused(false);
    sendMic(); sendMic();
    expect([hi.silence, hi.audio]).toEqual([5, 2]); // a short lead of silence, then the mic
    t.setPaused(true);
    for (let i = 0; i < 30; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    expect([hi.silence, hi.audio, hi.ends, en.ends]).toEqual([35, 2, 0, 0]); // released: silence, no end
    t.setPaused(false);
    sendMic();
    expect([hi.silence, hi.audio]).toEqual([35, 3]); // pressed again: straight back to the mic
    expect(made).toHaveLength(2);
  });

  it('push to talk: a long release ends the stream, and the next press gets fresh sessions', async () => {
    const { t, QUIET_FEED_MS } = await startTranslator();
    sendMic();
    t.setPaused(true);
    for (let i = 0; i < QUIET_FEED_MS / 100 + 5; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    const [hi, en] = made;
    expect([hi.ends, en.ends]).toEqual([1, 1]);
    const silence = hi.silence;
    sendMic();
    expect(hi.silence).toBe(silence); // nothing more after the end
    t.setPaused(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(made.length).toBeGreaterThan(2); // replacements opened
  });

  it('does not count silence or a paused panel as being ignored', async () => {
    const { t } = await startTranslator();
    micRms = 0; // nobody talking
    for (let i = 0; i < 200; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    micRms = 0.1;
    t.setPaused(true);
    for (let i = 0; i < 200; i++) { sendMic(); await vi.advanceTimersByTimeAsync(100); }
    expect(made).toHaveLength(2);
  });

  it('waits longer each time a fresh session stays quiet too (not speech), then resets on words', async () => {
    const { traces } = await startTranslator();
    await talk(6100, false);
    expect(traces.filter((k) => k === 'stall')).toHaveLength(2); // both lanes, after 6 s of voice
    await talk(6100, false);
    expect(traces.filter((k) => k === 'stall')).toHaveLength(2); // now waits 12 s
    await talk(6100, false);
    expect(traces.filter((k) => k === 'stall')).toHaveLength(4);
    open().forEach((s) => hears(s, 'hi'));
    await talk(6100, false);
    expect(traces.filter((k) => k === 'stall')).toHaveLength(6); // back to 6 s
  });

  it('keeps the stuck session if a fresh one cannot be opened, and tries again later', async () => {
    const { t, traces } = await startTranslator();
    failConnect = true;
    await talk(13_000, false);
    expect(traces).toContain('stall_failed');
    expect(open()).toHaveLength(2);
    expect(t.isRunning).toBe(true);
    failConnect = false;
    await talk(6100, false);
    expect(made.filter((s) => s.closed)).toHaveLength(2);
    expect(open()).toHaveLength(2);
  });

  const drop = (s: FakeSession) => { s.closed = true; s.callbacks.onclose({ code: 1006, reason: '' }); };

  it('comes back by itself when both lanes drop and the first reconnects fail (class Wi-Fi)', async () => {
    const { t, status, traces } = await startTranslator();
    failConnect = true;
    made.forEach(drop);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.isRunning).toBe(true);
    expect(status.at(-1)).toBe('reconnecting');
    expect(traces).toContain('retry');
    failConnect = false;
    await vi.advanceTimersByTimeAsync(6000);
    expect(open().map((s) => s.lane).sort()).toEqual(['en', 'hi']);
    expect(status.at(-1)).toBe('listening');
    expect(status.filter((s) => s === 'listening')).toHaveLength(2); // not "listening" with one lane still down
  });

  it('gives up on a reconnect that hangs and tries again', async () => {
    const { t, status, OPEN_TIMEOUT_MS } = await startTranslator();
    hangConnect = true;
    made.forEach(drop);
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS + 1000);
    hangConnect = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(t.isRunning).toBe(true);
    expect(open()).toHaveLength(2);
    expect(status.at(-1)).toBe('listening');
  });

  it('stops with an error only after two minutes without a connection', async () => {
    const { t, status, GIVE_UP_MS } = await startTranslator();
    failConnect = true;
    made.forEach(drop);
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS - 15_000);
    expect(t.isRunning).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.isRunning).toBe(false);
    expect(status.at(-1)).toBe('error');
  });

  it('retries a start that fails on the network, but not a wrong passcode', async () => {
    const { Translator } = await import('../src/translator');
    const status: string[] = [];
    let calls = 0;
    const make = (fatal: boolean) => new Translator({
      getToken: async () => {
        if (++calls <= 2) throw Object.assign(new Error('Failed to fetch'), { fatal });
        return { token: 't', model: 'm' };
      },
      onEvent: () => {}, onStatus: (s) => status.push(s), onLevel: () => {},
    });
    const p = make(false).start();
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    expect(status).toEqual(['connecting', 'listening']);
    status.length = 0; calls = 0;
    await make(true).start();
    expect(status).toEqual(['connecting', 'error']);
  });

  // From the Pixel 6 log of 2026-12-10: Hindi heard as Vietnamese, then the same words for a minute.
  const VIET = ' Thế thì vậy thôi. Rồi thế thôi. Đấy. Thật ra thì nó cũng rất là bình thường thôi.';

  it('swaps a lane that hears Hindi as Vietnamese for a fresh session, but not over and over', async () => {
    const { traces, events } = await startTranslator();
    const [hi, en] = ['hi', 'en'].map((l) => made.find((s) => s.lane === l)!);
    hears(hi, ' We are reading the story about the river today.');
    hears(en, VIET);
    await vi.advanceTimersByTimeAsync(0);
    expect(traces).toContain('offtrack');
    expect(en.closed).toBe(true);
    expect(hi.closed).toBe(false);
    expect(events).toContainEqual({ type: 'turn', lane: 'en' });
    const en2 = open().find((s) => s.lane === 'en')!;
    hears(en2, VIET + VIET);
    await vi.advanceTimersByTimeAsync(0);
    expect(en2.closed).toBe(false); // swapped just now; waits before trying again
    await vi.advanceTimersByTimeAsync(21_000);
    hears(en2, VIET);
    await vi.advanceTimersByTimeAsync(0);
    expect(en2.closed).toBe(true);
    expect(traces.filter((k) => k === 'offtrack')).toHaveLength(2);
  });

  it('swaps a lane stuck repeating the same words', async () => {
    const { traces } = await startTranslator();
    const en = made.find((s) => s.lane === 'en')!;
    hears(en, ' So that is it.'.repeat(12));
    await vi.advanceTimersByTimeAsync(0);
    expect(traces).toContain('offtrack');
    expect(en.closed).toBe(true);
  });

  it('retries a dropped connection at once when the network or the app comes back', async () => {
    const { t, status, traces } = await startTranslator();
    failConnect = true;
    made.forEach(drop);
    await vi.advanceTimersByTimeAsync(4000); // now waiting a few seconds before the next try
    failConnect = false;
    t.retryNow();
    await vi.advanceTimersByTimeAsync(10);
    expect(traces).toContain('retry_now');
    expect(open().map((s) => s.lane).sort()).toEqual(['en', 'hi']);
    expect(status.at(-1)).toBe('listening');
  });

  it('gives up on a hung connect when the network comes back, and says which step hung', async () => {
    const msgs: string[] = [];
    const { t } = await startTranslator();
    (t as unknown as { hooks: { onTrace(k: string, d: { message?: string }): void } }).hooks.onTrace = (k, d) => { if (k === 'retry') msgs.push(d.message ?? ''); };
    hangConnect = true;
    made.forEach(drop);
    await vi.advanceTimersByTimeAsync(6000); // hanging, well short of the 12 s timeout
    hangConnect = false;
    t.retryNow();
    await vi.advanceTimersByTimeAsync(10);
    expect(msgs[0]).toBe('Connecting took too long (session)');
    expect(open().map((s) => s.lane).sort()).toEqual(['en', 'hi']);
  });

  // Restarting (another mic picked in Settings, or Start again after an error) while an old
  // connect or reconnect is still in flight used to let that old step land in the new run.
  it('a reconnect from before a restart neither adds a session nor stops the new run', async () => {
    const { t, status } = await startTranslator();
    let release!: () => void;
    hangUntil = new Promise((r) => { release = r; });
    made.forEach(drop); // both lanes start reconnecting; their connects hang
    await vi.advanceTimersByTimeAsync(1000);
    hangUntil = null;
    t.stop();
    await t.start(); // new run, new sessions
    const fresh = open();
    expect(fresh.map((s) => s.lane).sort()).toEqual(['en', 'hi']);
    release(); // the old run's connects finally answer
    await vi.advanceTimersByTimeAsync(10);
    expect(open()).toEqual(fresh); // the late sessions were closed, the new ones kept
    sendMic();
    expect(fresh.map((s) => s.audio)).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(t.isRunning).toBe(true);
    expect(status.at(-1)).toBe('listening');
  });

  it('a start that fails after a restart does not stop the run that replaced it', async () => {
    const { Translator } = await import('../src/translator');
    const status: string[] = [];
    let slow = true;
    const t = new Translator({
      getToken: async () => {
        if (slow) { slow = false; await new Promise((r) => setTimeout(r, 5000)); throw new Error('no network'); }
        return { token: 't', model: 'm' };
      },
      onEvent: () => {}, onStatus: (s) => status.push(s), onLevel: () => {},
    });
    const first = t.start();
    await vi.advanceTimersByTimeAsync(100);
    t.stop();
    await t.start();
    await vi.advanceTimersByTimeAsync(40_000);
    await first;
    expect(t.isRunning).toBe(true);
    expect(status).not.toContain('error');
    expect(open()).toHaveLength(2);
  });

  it('lets go of the mic when stopped while the mic prompt was open', async () => {
    const { Translator } = await import('../src/translator');
    let answer!: () => void;
    const stopped: string[] = [];
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise((r) => { answer = () => r({ getTracks: () => [{ stop: () => stopped.push('track') }] }); }) } });
    const t = new Translator({ getToken: async () => ({ token: 't', model: 'm' }), onEvent: () => {}, onStatus: () => {}, onLevel: () => {} });
    const p = t.start();
    t.stop();
    answer();
    await p;
    expect(stopped).toEqual(['track']);
    expect(made).toHaveLength(0);
  });

  it('says "reconnecting", not "listening", when resumed while a lane is still down', async () => {
    const { t, status } = await startTranslator();
    t.setPaused(true);
    failConnect = true;
    drop(made[0]);
    await vi.advanceTimersByTimeAsync(2000);
    t.setPaused(false);
    expect(status.at(-1)).toBe('reconnecting');
    failConnect = false;
    await vi.advanceTimersByTimeAsync(6000);
    expect(status.at(-1)).toBe('listening');
  });

  it('hands on each lane\'s spoken translation (the Gemini voice)', async () => {
    const { speech } = await startTranslator();
    const hi = made.find((s) => s.lane === 'hi')!;
    hi.callbacks.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAA=', mimeType: 'audio/pcm;rate=24000' } }] }, outputTranscription: { text: 'नमस्ते' } } });
    expect(speech).toEqual(['hi:AAA=:audio/pcm;rate=24000']);
  });

  it('holdLane stops one lane listening and leaves the other alone', async () => {
    const { t } = await startTranslator();
    t.holdLane('en', true);
    sendMic();
    const by = (l: string) => made.find((s) => s.lane === l)!.audio;
    expect([by('hi'), by('en')]).toEqual([1, 0]);
    // A held lane isn't "ignoring" the speaker, so it is never swapped for going quiet.
    for (let i = 0; i < 100; i++) sendMic();
    expect(made).toHaveLength(2);
    t.holdLane('en', false);
    sendMic();
    expect([by('hi'), by('en')]).toEqual([102, 1]);
  });
});
