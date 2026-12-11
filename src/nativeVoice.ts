// The "Gemini" voice: plays the Hindi lane's own spoken translation, which Live Translate streams
// alongside its transcript anyway. No second request (ElevenLabs) is needed, so there is nothing to
// wait for once a line ends.
//
// Two timings, picked in Settings:
// - "line": a line's audio is kept until the line ends and is accepted as an English line, then
//   played at once. The mic is held while it plays, like the ElevenLabs voice. Audio for a line the
//   captions drop (an echo, a misheard language) is thrown away at the line end (cut()).
// - "live": audio is played the moment it arrives, while the speaker is still talking, like an
//   interpreter. Only the into-English lane stops listening while it plays (it would translate the
//   voice back); the into-Hindi lane keeps hearing the speaker. Nothing can be taken back, so a
//   line the captions later drop may still have been spoken.
//
// Holding the mic must never outlast the sound: the hold is released by a wall-clock timer set
// from the audio's length, so a suspended AudioContext can't leave the panel deaf.

export type NativeMode = 'line' | 'live';

export interface NativeTiming {
  mode: NativeMode;
  audioMs: number; // length of the audio (line mode: the whole line; live mode: the first piece)
}

interface NativeHooks {
  onSpeaking(on: boolean): void;
  onTiming?(t: NativeTiming): void;
  makeContext?(): AudioContext;
}

interface Chunk { samples: Float32Array; rate: number }

const OUT_RATE = 24000; // Live API output: 16-bit little-endian mono PCM at 24 kHz
const LEAD_S = 0.03; // scheduling margin so the first samples aren't clipped
const TAIL_MS = 150; // the mic stays held a moment after the sound ends (room echo)

export function decodePcm(base64: string, mimeType = ''): Chunk {
  const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1]) || OUT_RATE;
  const bin = atob(base64);
  const n = bin.length >> 1;
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    samples[i] = v / 0x8000;
  }
  return { samples, rate };
}

export class NativeVoice {
  mode: NativeMode = 'line';
  private ctx?: AudioContext;
  private gain?: GainNode;
  private vol = 0.8;
  private pending: Chunk[] = []; // line mode: audio of the line in progress
  private endAt = 0; // AudioContext time when everything scheduled has played
  private sources = new Set<AudioBufferSourceNode>();
  private release?: ReturnType<typeof setTimeout>;
  private on = false;

  constructor(private hooks: NativeHooks) {}

  set volume(v: number) {
    this.vol = Math.max(0, Math.min(1, v));
    if (this.gain) this.gain.gain.value = this.vol;
  }

  // Creates (or wakes) the audio output. Call from a tap too, so autoplay rules allow sound.
  ready(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = this.hooks.makeContext?.() ?? new AudioContext({ sampleRate: OUT_RATE });
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.vol;
      this.gain.connect(this.ctx.destination);
      this.endAt = 0;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  // A piece of the Hindi lane's spoken translation.
  add(base64: string, mimeType: string) {
    const chunk = decodePcm(base64, mimeType);
    if (!chunk.samples.length) return;
    if (this.mode === 'line') { this.pending.push(chunk); return; }
    const first = !this.on; // the start of a run of speech, logged once
    const ms = this.play([chunk]);
    if (first) this.timing(ms);
  }

  // Line mode: the line just ended and is an English line: speak what it said.
  say() {
    const chunks = this.pending;
    this.pending = [];
    if (this.mode !== 'line' || !chunks.length) return false;
    this.timing(this.play(chunks));
    return true;
  }

  // The line ended: audio not claimed by say() belonged to a line that isn't spoken.
  cut() { this.pending = []; }

  stop() {
    this.pending = [];
    for (const s of this.sources) { try { s.stop(); } catch { /* already ended */ } }
    this.sources.clear();
    this.endAt = 0;
    clearTimeout(this.release);
    this.speaking(false);
  }

  // Schedules the chunks back to back after anything already playing; returns their length in ms.
  private play(chunks: Chunk[]): number {
    const ctx = this.ready();
    const now = ctx.currentTime;
    let at = Math.max(now + LEAD_S, this.endAt);
    let total = 0;
    for (const c of chunks) {
      const buf = ctx.createBuffer(1, c.samples.length, c.rate);
      buf.getChannelData(0).set(c.samples);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.gain!);
      src.onended = () => this.sources.delete(src);
      src.start(at);
      this.sources.add(src);
      at += buf.duration;
      total += buf.duration;
    }
    this.endAt = at;
    this.speaking(true);
    clearTimeout(this.release);
    this.release = setTimeout(() => this.speaking(false), (at - now) * 1000 + TAIL_MS);
    return Math.round(total * 1000);
  }

  private timing(audioMs: number) {
    try { this.hooks.onTiming?.({ mode: this.mode, audioMs }); } catch { /* logging only */ }
  }

  private speaking(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.hooks.onSpeaking(on);
  }
}
