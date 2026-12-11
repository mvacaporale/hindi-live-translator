// Tap to record, tap again to send: a joined phone records one clip with its own mic and the
// server translates it (server/clip.ts). Audio is taken as 16 kHz mono and sent as a WAV file,
// which Gemini reads on every platform (Chrome's MediaRecorder only makes WebM).

const RATE = 16000;

// Copies each block of mic samples out to the page.
const WORKLET = `
class Grab extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('grab', Grab);`;

// 16-bit PCM WAV of mono float samples.
export function encodeWav(chunks: Float32Array[], rate = RATE): Uint8Array {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  let o = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++, o += 2) {
      const s = Math.max(-1, Math.min(1, c[i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
  }
  return new Uint8Array(buf);
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export class ClipRecorder {
  private stream?: MediaStream;
  private ctx?: AudioContext;
  private chunks: Float32Array[] = [];
  private startedAt = 0;

  get recording() { return !!this.ctx; }
  get seconds() { return this.ctx ? (Date.now() - this.startedAt) / 1000 : 0; }

  async start() {
    if (this.ctx) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const ctx = new AudioContext({ sampleRate: RATE });
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      const node = new AudioWorkletNode(ctx, 'grab');
      this.chunks = [];
      node.port.onmessage = (e) => this.chunks.push(e.data as Float32Array);
      ctx.createMediaStreamSource(stream).connect(node);
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => {});
      throw e;
    }
    this.stream = stream;
    this.ctx = ctx;
    this.startedAt = Date.now();
  }

  // Ends the recording and returns it as WAV (null when nothing was recorded).
  stop(): Uint8Array | null {
    if (!this.ctx) return null;
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx.close().catch(() => {});
    this.ctx = this.stream = undefined;
    const chunks = this.chunks;
    this.chunks = [];
    const samples = chunks.reduce((a, c) => a + c.length, 0);
    return samples < RATE / 4 ? null : encodeWav(chunks); // under 0.25 s: a mis-tap
  }
}
