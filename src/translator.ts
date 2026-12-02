// Mic capture + two Gemini Live Translate sessions fed the same audio:
// lane "hi" translates whatever is said into Hindi, lane "en" into English.
// With echoTargetLanguage off, each lane stays quiet when it hears its own target language,
// so the lane that answers tells us who spoke (see transcript.ts).
import { GoogleGenAI, type LiveServerMessage, type Session } from '@google/genai';
import { liveConfig } from '../server/liveConfig';
import type { Lane, TranscriptEvent } from './transcript';

export type Status = 'idle' | 'connecting' | 'listening' | 'paused' | 'reconnecting' | 'error';

export interface TokenInfo { token: string; model: string }

export interface TranslatorHooks {
  getToken(lane: Lane): Promise<TokenInfo>;
  onEvent(ev: TranscriptEvent): void;
  onStatus(s: Status, detail?: string): void;
  onLevel(rms: number): void;
}

const SAMPLE_RATE = 16000;
const LANES: Lane[] = ['hi', 'en'];
// Live Translate streams without clear turn ends, so a pause this long ends the caption line.
export const SILENCE_MS = 1100;
export const QUICK_SILENCE_MS = 600;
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

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export class Translator {
  private ctx?: AudioContext;
  private stream?: MediaStream;
  private sessions: Partial<Record<Lane, Session>> = {};
  private stopped = true;
  private paused = false;
  private held = false; // not listening while the panel speaks, without changing the status
  private failures: number[] = [];
  silenceMs = SILENCE_MS; // how long a pause ends a caption line
  private silence: Partial<Record<Lane, ReturnType<typeof setTimeout>>> = {};

  constructor(private hooks: TranslatorHooks) {}

  async start(deviceId?: string) {
    this.stopped = false;
    this.paused = false;
    this.hooks.onStatus('connecting');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      const node = new AudioWorkletNode(this.ctx, 'pcm');
      node.port.onmessage = (e) => this.onAudio(e.data.pcm, e.data.rms);
      this.ctx.createMediaStreamSource(this.stream).connect(node);
      await Promise.all(LANES.map((l) => this.connect(l)));
      this.hooks.onStatus('listening');
    } catch (e) {
      this.stop();
      this.hooks.onStatus('error', (e as Error).message || String(e));
    }
  }

  // Stop sending audio while the panel speaks; Gemini still finishes what it already heard.
  hold(on: boolean) {
    if (on === this.held) return;
    this.held = on;
    if (on) for (const s of Object.values(this.sessions)) s?.sendRealtimeInput({ audioStreamEnd: true });
  }

  setPaused(p: boolean) {
    if (this.stopped || p === this.paused) return;
    this.paused = p;
    if (p) for (const s of Object.values(this.sessions)) s?.sendRealtimeInput({ audioStreamEnd: true });
    this.hooks.onStatus(p ? 'paused' : 'listening');
  }

  get isPaused() { return this.paused; }
  get isRunning() { return !this.stopped; }

  stop() {
    this.stopped = true;
    for (const t of Object.values(this.silence)) clearTimeout(t);
    this.silence = {};
    for (const s of Object.values(this.sessions)) s?.close();
    this.sessions = {};
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.ctx = undefined;
    this.stream = undefined;
    this.hooks.onLevel(0);
  }

  private onAudio(pcm: ArrayBuffer, rms: number) {
    if (this.paused || this.held) { this.hooks.onLevel(0); return; }
    this.hooks.onLevel(rms);
    const data = toBase64(pcm);
    for (const s of Object.values(this.sessions)) {
      s?.sendRealtimeInput({ audio: { data, mimeType: `audio/pcm;rate=${SAMPLE_RATE}` } });
    }
  }

  private async connect(lane: Lane) {
    const { token, model } = await this.hooks.getToken(lane);
    const ai = new GoogleGenAI({ apiKey: token, httpOptions: { apiVersion: 'v1alpha' } });
    let session: Session | undefined = undefined;
    session = await ai.live.connect({
      model,
      config: liveConfig(lane), // must match what the token locked in
      callbacks: {
        onmessage: (m: LiveServerMessage) => this.onMessage(lane, m),
        onerror: (e: ErrorEvent) => console.warn(`[${lane}] error`, e.message),
        onclose: (e: CloseEvent) => session && this.onClose(lane, session, e),
      },
    });
    this.sessions[lane] = session;
  }

  private onMessage(lane: Lane, m: LiveServerMessage) {
    if (DEBUG) console.log(`[${lane}]`, JSON.stringify({ ...m, serverContent: { ...m.serverContent, modelTurn: undefined } }));
    const c = m.serverContent;
    const heard = c?.inputTranscription?.text, said = c?.outputTranscription?.text;
    if (heard) this.hooks.onEvent({ type: 'input', lane, text: heard });
    if (said) this.hooks.onEvent({ type: 'output', lane, text: said });
    if (c?.turnComplete) this.endLine(lane);
    else if (heard || said) {
      clearTimeout(this.silence[lane]);
      this.silence[lane] = setTimeout(() => this.endLine(lane), this.silenceMs);
    }
    if (m.goAway) this.sessions[lane]?.close(); // server is about to end it; reconnect now
  }

  private endLine(lane: Lane) {
    clearTimeout(this.silence[lane]);
    delete this.silence[lane];
    this.hooks.onEvent({ type: 'turn', lane });
  }

  private async onClose(lane: Lane, session: Session, e: CloseEvent) {
    if (this.stopped || this.sessions[lane] !== session) return;
    delete this.sessions[lane];
    this.hooks.onEvent({ type: 'turn', lane });
    const now = Date.now();
    this.failures = [...this.failures.filter((t) => now - t < 60_000), now];
    if (this.failures.length > 4) {
      this.stop();
      this.hooks.onStatus('error', `Connection keeps dropping (${e.reason || e.code}).`);
      return;
    }
    this.hooks.onStatus('reconnecting');
    await new Promise((r) => setTimeout(r, 500 * this.failures.length));
    if (this.stopped) return;
    try {
      await this.connect(lane);
      this.hooks.onStatus(this.paused ? 'paused' : 'listening');
    } catch (err) {
      this.stop();
      this.hooks.onStatus('error', (err as Error).message);
    }
  }
}
