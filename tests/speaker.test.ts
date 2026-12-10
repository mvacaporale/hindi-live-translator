import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Speaker, STALL_MS, type SpeechTiming } from '../src/speaker';

// Stand-ins for the browser's audio element and MediaSource. They model the behaviour that
// froze the panel: play() does not resolve until enough audio has been buffered, and `ended`
// only fires once the stream has been marked finished.
const NEEDED_TO_START = 4000;
const urls = new Map<string, FakeMediaSource>();

class FakeSourceBuffer extends EventTarget {
  constructor(private ms: FakeMediaSource) { super(); }
  appendBuffer(chunk: Uint8Array) {
    queueMicrotask(() => {
      this.ms.bytes += chunk.length;
      this.dispatchEvent(new Event('updateend'));
      this.ms.audio?.check();
    });
  }
}
class FakeMediaSource extends EventTarget {
  static isTypeSupported = () => true;
  readyState = 'closed';
  bytes = 0;
  audio?: FakeAudio;
  addSourceBuffer() { return new FakeSourceBuffer(this); }
  endOfStream() { this.readyState = 'ended'; this.audio?.check(); }
}
class FakeAudio {
  volume = 1;
  currentTime = 0;
  onended: (() => void) | null = null;
  onpause: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onplaying: (() => void) | null = null;
  private ms?: FakeMediaSource;
  private started?: () => void;
  private playing = false;
  set src(url: string) {
    const ms = this.ms = urls.get(url)!;
    ms.audio = this;
    queueMicrotask(() => { ms.readyState = 'open'; ms.dispatchEvent(new Event('sourceopen')); });
  }
  play() { return new Promise<void>((r) => { this.started = r; this.check(); }); }
  pause() { if (this.playing) { this.playing = false; this.onpause?.(); } }
  removeAttribute() { this.ms = undefined; }
  check() {
    if (!this.ms || !this.started) return;
    if (!this.playing && this.ms.bytes >= NEEDED_TO_START) { this.playing = true; this.started(); this.onplaying?.(); }
    if (this.playing && this.ms.readyState === 'ended') { this.playing = false; this.currentTime++; this.onended?.(); }
  }
}

// A response whose audio arrives in small pieces; with `stopAfter` it goes quiet and never ends.
function audioResponse(chunks: number, stopAfter = Infinity): Response {
  let sent = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent >= stopAfter) return new Promise<void>(() => {});
      if (sent === chunks) return c.close();
      sent++;
      c.enqueue(new Uint8Array(1000));
    },
  }, { highWaterMark: 0 }));
}

function setup(fetchAudio: (text: string) => Promise<Response>) {
  const log: string[] = [];
  const timings: SpeechTiming[] = [];
  const speaker = new Speaker({
    fetchAudio,
    onSpeaking: (on) => log.push(on ? 'speaking' : 'quiet'),
    onError: (msg) => log.push(`error: ${msg}`),
    onTiming: (t) => timings.push(t),
  });
  return { speaker, log, timings };
}

describe('Speaker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('MediaSource', FakeMediaSource);
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((ms) => {
      const url = `blob:fake-${n++}`;
      urls.set(url, ms as unknown as FakeMediaSource);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    urls.clear();
  });

  it('finishes a line whose audio arrives in pieces too small to start playing on their own', async () => {
    const { speaker, log } = setup(async () => audioResponse(8));
    speaker.say('नमस्ते');
    await vi.advanceTimersByTimeAsync(100);
    expect(log).toEqual(['speaking', 'quiet']);
  });

  it('speaks queued lines one after another', async () => {
    const { speaker, log } = setup(async () => audioResponse(8));
    speaker.say('एक');
    speaker.say('दो');
    await vi.advanceTimersByTimeAsync(100);
    expect(log).toEqual(['speaking', 'quiet']); // held across both lines
  });

  it('gives up on audio that stops arriving, so the mic is released', async () => {
    const { speaker, log } = setup(async () => audioResponse(8, 2));
    speaker.say('नमस्ते');
    await vi.advanceTimersByTimeAsync(STALL_MS - 1000);
    expect(log).toEqual(['speaking']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(log).toEqual(['speaking', 'error: Speech stalled', 'quiet']);
  });

  it('gives up on a request that never answers, without ever holding the mic', async () => {
    const { speaker, log } = setup(() => new Promise<Response>(() => {}));
    speaker.say('नमस्ते');
    await vi.advanceTimersByTimeAsync(STALL_MS + 100);
    expect(log).toEqual(['error: Speech took too long to start']);
    speaker.say('फिर'); // the next line is still tried
    await vi.advanceTimersByTimeAsync(STALL_MS + 100);
    expect(log).toHaveLength(2);
  });

  it('lets the mic go while the next line is slow to arrive', async () => {
    let n = 0;
    const { speaker, log } = setup(() => (n++ ? new Promise<Response>(() => {}) : Promise.resolve(audioResponse(8))));
    speaker.say('एक');
    speaker.say('दो');
    await vi.advanceTimersByTimeAsync(1000);
    expect(log).toEqual(['speaking', 'quiet']);
  });

  it('reports a failed request and drops the lines queued behind it', async () => {
    const { speaker, log } = setup(() => Promise.reject(new Error('Speech failed (502)')));
    speaker.say('एक');
    speaker.say('दो');
    await vi.advanceTimersByTimeAsync(100);
    expect(log).toEqual(['error: Speech failed (502)']);
  });

  it('stop() ends the current line quietly', async () => {
    const { speaker, log } = setup(async () => audioResponse(8, 2));
    speaker.say('नमस्ते');
    await vi.advanceTimersByTimeAsync(1000);
    speaker.stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(log).toEqual(['speaking', 'quiet']);
  });

  it('stop() lets go of the mic at once while the next line is still being fetched', async () => {
    let n = 0;
    const { speaker, log } = setup(() => (n++ === 0 ? Promise.resolve(audioResponse(8)) : new Promise<Response>(() => {})));
    speaker.say('एक');
    speaker.say('दो'); // never answers
    await vi.advanceTimersByTimeAsync(200);
    expect(log).toEqual(['speaking']); // still held from the first line, waiting for the second
    speaker.stop(); // voice switched off
    expect(log).toEqual(['speaking', 'quiet']);
  });

  it('uses audio fetched before the line ended when the line comes out the same', async () => {
    const asked: string[] = [];
    const { speaker, log, timings } = setup(async (text) => { asked.push(text); return audioResponse(8); });
    speaker.prefetch('नमस्ते बच्चों');
    await vi.advanceTimersByTimeAsync(700); // the rest of the pause
    expect(log).toEqual([]); // nothing is said before the line ends
    speaker.say('नमस्ते बच्चों ');
    await vi.advanceTimersByTimeAsync(100);
    expect(asked).toEqual(['नमस्ते बच्चों']);
    expect(log).toEqual(['speaking', 'quiet']);
    expect(timings).toEqual([{ chars: 13, early: true, queued: false, readyMs: 0, soundMs: 0 }]);
  });

  it('throws early audio away when the line went on, and fetches the finished line', async () => {
    const asked: string[] = [];
    const cancelled: string[] = [];
    const { speaker, log, timings } = setup(async (text) => {
      asked.push(text);
      const r = audioResponse(8);
      const body = r.body!;
      const cancel = body.cancel.bind(body);
      body.cancel = (why) => { cancelled.push(text); return cancel(why); };
      return r;
    });
    speaker.prefetch('नमस्ते');
    await vi.advanceTimersByTimeAsync(100);
    speaker.prefetch('नमस्ते बच्चों'); // more words came after a short pause
    await vi.advanceTimersByTimeAsync(100);
    speaker.say('नमस्ते बच्चों, आज');
    await vi.advanceTimersByTimeAsync(100);
    expect(asked).toEqual(['नमस्ते', 'नमस्ते बच्चों', 'नमस्ते बच्चों, आज']);
    expect(cancelled).toEqual(['नमस्ते', 'नमस्ते बच्चों']);
    expect(log).toEqual(['speaking', 'quiet']);
    expect(timings.map((t) => t.early)).toEqual([false]);
  });

  it('stop() throws away early audio too', async () => {
    const asked: string[] = [];
    const { speaker } = setup(async (text) => { asked.push(text); return audioResponse(8); });
    speaker.prefetch('एक');
    speaker.stop();
    speaker.say('एक');
    await vi.advanceTimersByTimeAsync(100);
    expect(asked).toEqual(['एक', 'एक']);
  });
});
