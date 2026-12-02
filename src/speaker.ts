// Speaks finished Hindi translations aloud, one at a time, via /api/speak (ElevenLabs).
// While it speaks, the translator stops listening so the panel doesn't translate its own voice.
// Audio is played as it streams in (MediaSource), and the next line's audio is requested while
// the current one plays, so speech starts sooner without changing what is said.

export interface SpeakerHooks {
  fetchAudio(text: string): Promise<Response>;
  onSpeaking(on: boolean): void;
  onError(msg: string): void;
}

const canStream = () => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg');

export class Speaker {
  private queue: Promise<Response>[] = [];
  private busy = false;
  private audio = new Audio();
  private gen = 0; // bumps on stop() so stale playback ends quietly

  constructor(private hooks: SpeakerHooks) {}

  set volume(v: number) { this.audio.volume = Math.max(0, Math.min(1, v)); }

  say(text: string) {
    const p = this.hooks.fetchAudio(text);
    p.catch(() => { /* reported when its turn comes */ });
    this.queue.push(p);
    if (!this.busy) void this.next();
  }

  stop() {
    this.gen++;
    this.queue = [];
    this.audio.pause();
    this.audio.removeAttribute('src');
  }

  private async next() {
    const p = this.queue.shift();
    if (p === undefined) {
      this.busy = false;
      this.hooks.onSpeaking(false);
      return;
    }
    this.busy = true;
    this.hooks.onSpeaking(true);
    const gen = this.gen;
    let url = '';
    try {
      const res = await p;
      if (gen !== this.gen) return void this.next();
      url = canStream() && res.body ? await this.streamInto(res.body) : URL.createObjectURL(await res.blob());
      if (this.audio.src !== url) { this.audio.src = url; await this.audio.play(); }
      await new Promise<void>((done) => {
        this.audio.onended = this.audio.onpause = this.audio.onerror = () => done();
      });
    } catch (e) {
      if (gen === this.gen) {
        this.queue = [];
        this.hooks.onError((e as Error).message);
      }
    }
    if (url) URL.revokeObjectURL(url);
    void this.next();
  }

  // Starts playback as soon as the first chunk arrives; keeps appending the rest in the background.
  private async streamInto(body: ReadableStream<Uint8Array>): Promise<string> {
    const ms = new MediaSource();
    const url = URL.createObjectURL(ms);
    this.audio.src = url;
    await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    const sb = ms.addSourceBuffer('audio/mpeg');
    const reader = body.getReader();
    const append = (chunk: Uint8Array) => new Promise<void>((done, fail) => {
      sb.addEventListener('updateend', () => done(), { once: true });
      sb.addEventListener('error', () => fail(new Error('Audio stream failed')), { once: true });
      sb.appendBuffer(chunk as BufferSource);
    });
    const first = await reader.read();
    if (first.done) { ms.endOfStream(); throw new Error('No audio received'); }
    await append(first.value);
    await this.audio.play();
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (ms.readyState !== 'open') return void reader.cancel();
          await append(value);
        }
        if (ms.readyState === 'open') ms.endOfStream();
      } catch { /* stopped mid-stream */ }
    })();
    return url;
  }
}
