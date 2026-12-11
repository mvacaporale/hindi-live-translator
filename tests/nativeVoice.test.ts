import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeVoice, decodePcm } from '../src/nativeVoice';

// A stand-in AudioContext that records what was scheduled. Its clock never moves on its own,
// like a context the browser left suspended.
class FakeCtx {
  state = 'running';
  currentTime = 0;
  destination = {};
  started: { at: number; frames: number; rate: number }[] = [];
  createGain() { return { gain: { value: 1 }, connect() {} }; }
  createBuffer(_ch: number, frames: number, rate: number) {
    const data = new Float32Array(frames);
    return { duration: frames / rate, getChannelData: () => data, frames, rate };
  }
  createBufferSource() {
    const started = this.started;
    return {
      buffer: null as null | { frames: number; rate: number },
      onended: null,
      connect() {},
      start(at: number) { started.push({ at, frames: this.buffer!.frames, rate: this.buffer!.rate }); },
      stop() {},
    };
  }
  resume() { return Promise.resolve(); }
}

// `ms` of 24 kHz 16-bit PCM, base64.
function pcm(ms: number, value = 0x4000): string {
  const n = (24000 * ms) / 1000;
  const bytes = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) { bytes[2 * i] = value & 0xff; bytes[2 * i + 1] = (value >> 8) & 0xff; }
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
const MIME = 'audio/pcm;rate=24000';

function setup() {
  const ctx = new FakeCtx();
  const speaking: boolean[] = [];
  const timings: object[] = [];
  const v = new NativeVoice({
    makeContext: () => ctx as unknown as AudioContext,
    onSpeaking: (on) => speaking.push(on),
    onTiming: (t) => timings.push(t),
  });
  return { ctx, v, speaking, timings };
}

describe('NativeVoice', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('decodes little-endian 16-bit PCM and reads the rate', () => {
    const c = decodePcm(btoa(String.fromCharCode(0x00, 0x40, 0x00, 0xc0)), 'audio/pcm;rate=16000');
    expect(c.rate).toBe(16000);
    expect([...c.samples]).toEqual([0.5, -0.5]);
  });

  it('after each line: keeps the audio until the line is said, then plays it back to back', () => {
    const { ctx, v, speaking } = setup();
    v.add(pcm(500), MIME);
    v.add(pcm(250), MIME);
    expect(ctx.started).toHaveLength(0);
    expect(speaking).toEqual([]);
    expect(v.say()).toBe(true);
    expect(ctx.started).toHaveLength(2);
    expect(ctx.started[1].at).toBeCloseTo(ctx.started[0].at + 0.5);
    expect(speaking).toEqual([true]);
  });

  it('drops the audio of a line that is not spoken', () => {
    const { ctx, v } = setup();
    v.add(pcm(300), MIME);
    v.cut();
    expect(v.say()).toBe(false);
    expect(ctx.started).toHaveLength(0);
  });

  it('lets go of the mic when the sound is over, even if the audio clock is stuck', () => {
    const { v, speaking } = setup();
    v.add(pcm(1000), MIME);
    v.say();
    vi.advanceTimersByTime(900);
    expect(speaking).toEqual([true]);
    vi.advanceTimersByTime(400);
    expect(speaking).toEqual([true, false]);
  });

  it('while you talk: plays each piece as it arrives and logs one timing per run', () => {
    const { ctx, v, speaking, timings } = setup();
    v.mode = 'live';
    v.add(pcm(200), MIME);
    expect(ctx.started).toHaveLength(1);
    v.add(pcm(200), MIME);
    expect(ctx.started[1].at).toBeCloseTo(ctx.started[0].at + 0.2);
    expect(speaking).toEqual([true]);
    expect(timings).toEqual([{ mode: 'live', audioMs: 200 }]);
    expect(v.say()).toBe(false); // nothing left to say at the line end
  });

  it('stop() silences it and releases the mic at once', () => {
    const { v, speaking } = setup();
    v.add(pcm(1000), MIME);
    v.say();
    v.stop();
    expect(speaking).toEqual([true, false]);
    v.add(pcm(100), MIME);
    v.cut();
    expect(v.say()).toBe(false);
  });
});
