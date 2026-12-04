// Speaks finished Hindi translations aloud, one at a time, via /api/speak (ElevenLabs).
// While it speaks, the translator stops listening so the panel doesn't translate its own voice.
// Audio is played as it streams in (MediaSource), and the next line's audio is requested while
// the current one plays, so speech starts sooner without changing what is said.
//
// The mic is held only from the moment a line's audio has arrived, not while it is being fetched.
// Because the mic is held while a line is spoken, a line that never finishes would freeze the
// whole panel. So every wait here has a way out: audio that doesn't arrive or stops advancing for
// STALL_MS is given up on and reported through onError.

export interface SpeakerHooks {
  fetchAudio(text: string): Promise<Response>;
  onSpeaking(on: boolean): void;
  onError(msg: string): void;
}

export const STALL_MS = 8000;
const WAIT_HOLD_MS = 400;

const canStream = () => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg');

export class Speaker {
  private queue: Promise<Response>[] = [];
  private busy = false;
  private audio = new Audio();
  private gen = 0; // bumps on stop() so stale playback ends quietly
  private cancel?: () => void; // ends the line being played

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
    this.cancel?.();
  }

  private on = false;
  private speaking(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.hooks.onSpeaking(on);
  }

  private async next() {
    const p = this.queue.shift();
    if (p === undefined) {
      this.busy = false;
      this.speaking(false);
      return;
    }
    this.busy = true;
    const gen = this.gen;
    // The mic is only held once there is audio to play. A slow request must not stop translation
    // while it waits, so a hold left over from the previous line is let go after WAIT_HOLD_MS.
    const letGo = setTimeout(() => { if (gen === this.gen) this.speaking(false); }, WAIT_HOLD_MS);
    try {
      const res = await new Promise<Response>((done, fail) => {
        const timer = setTimeout(() => fail(new Error('Speech took too long to start')), STALL_MS);
        p.then(done, fail).finally(() => clearTimeout(timer));
      });
      clearTimeout(letGo);
      if (gen === this.gen) {
        this.speaking(true);
        await this.play(res, gen);
      }
    } catch (e) {
      clearTimeout(letGo);
      if (gen === this.gen) {
        this.queue = [];
        this.hooks.onError((e as Error).message);
      }
    }
    void this.next();
  }

  // Resolves when the line has been spoken or stopped; rejects when playback fails or stalls.
  private async play(res: Response, gen: number) {
    const a = this.audio;
    let url = '';
    let watchdog: ReturnType<typeof setInterval> | undefined;
    try {
      await new Promise<void>((done, fail) => {
        this.cancel = done;
        a.onended = a.onpause = () => done();
        a.onerror = () => fail(new Error('Audio playback failed'));
        let at = -1, since = Date.now();
        watchdog = setInterval(() => {
          if (a.currentTime !== at) { at = a.currentTime; since = Date.now(); }
          else if (Date.now() - since >= STALL_MS) fail(new Error('Speech stalled'));
        }, 500);
        const start = () => { a.play().catch(fail); };
        if (canStream() && res.body) {
          const ms = new MediaSource();
          a.src = url = URL.createObjectURL(ms);
          ms.addEventListener('sourceopen', () => {
            this.pump(res.body!, ms, () => gen === this.gen).catch(fail);
          }, { once: true });
          start(); // resolves once enough audio has arrived; the pump is already feeding it
        } else {
          res.blob().then((blob) => {
            if (gen !== this.gen) return;
            a.src = url = URL.createObjectURL(blob);
            start();
          }, fail);
        }
      });
    } finally {
      clearInterval(watchdog);
      this.cancel = undefined;
      a.onended = a.onpause = a.onerror = null;
      if (gen === this.gen) { a.pause(); a.removeAttribute('src'); }
      if (url) URL.revokeObjectURL(url);
    }
  }

  // Feeds the response into the MediaSource as it arrives, then marks the end so `ended` fires.
  private async pump(body: ReadableStream<Uint8Array>, ms: MediaSource, alive: () => boolean) {
    const sb = ms.addSourceBuffer('audio/mpeg');
    const reader = body.getReader();
    const append = (chunk: Uint8Array) => new Promise<void>((done, fail) => {
      const off = () => { sb.removeEventListener('updateend', ok); sb.removeEventListener('error', bad); };
      const ok = () => { off(); done(); };
      const bad = () => { off(); fail(new Error('Audio stream failed')); };
      sb.addEventListener('updateend', ok);
      sb.addEventListener('error', bad);
      sb.appendBuffer(chunk as BufferSource);
    });
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!alive() || ms.readyState !== 'open') return void reader.cancel().catch(() => {});
        if (value.length) { await append(value); bytes += value.length; }
      }
    } catch (e) {
      if (!alive()) return;
      if (!bytes) throw e; // nothing to play; otherwise play out what did arrive
    }
    if (!alive()) return;
    if (!bytes) throw new Error('No audio received');
    if (ms.readyState === 'open') ms.endOfStream();
  }
}
