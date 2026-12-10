// Speaks finished Hindi translations aloud, one at a time, via /api/speak (ElevenLabs).
// While it speaks, the translator stops listening so the panel doesn't translate its own voice.
// Audio is played as it streams in (MediaSource), and the next line's audio is requested while
// the current one plays, so speech starts sooner without changing what is said.
// A line's audio can also be fetched before the line has ended (prefetch, on a short pause): if the
// finished line turns out to be the same text, that audio is used; otherwise it is thrown away.
//
// The mic is held only from the moment a line's audio has arrived, not while it is being fetched.
// Because the mic is held while a line is spoken, a line that never finishes would freeze the
// whole panel. So every wait here has a way out: audio that doesn't arrive or stops advancing for
// STALL_MS is given up on and reported through onError.

export interface SpeakerHooks {
  fetchAudio(text: string): Promise<Response>;
  onSpeaking(on: boolean): void;
  onError(msg: string): void;
  // How long each line took from say() to sound, for the usage log. Optional.
  onTiming?(t: SpeechTiming): void;
}

export interface SpeechTiming {
  chars: number;
  early: boolean; // its audio was fetched before the line ended
  queued: boolean; // it waited for an earlier line to finish
  readyMs: number; // say() until the response arrived (0 when it already had)
  soundMs: number; // say() until the audio started playing
}

interface Line { text: string; p: Promise<Response>; at: number; early: boolean; queued: boolean }

export const STALL_MS = 8000;
const WAIT_HOLD_MS = 400;

const canStream = () => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg');

export class Speaker {
  private queue: Line[] = [];
  private ahead?: { text: string; p: Promise<Response> }; // fetched before its line ended
  private busy = false;
  private audio = new Audio();
  private gen = 0; // bumps on stop() so stale playback ends quietly
  private cancel?: () => void; // ends the line being played

  constructor(private hooks: SpeakerHooks) {}

  set volume(v: number) { this.audio.volume = Math.max(0, Math.min(1, v)); }

  say(text: string) {
    text = text.trim();
    const early = this.ahead?.text === text;
    const p = early ? this.ahead!.p : this.fetch(text);
    if (!early) this.discard();
    this.ahead = undefined;
    this.queue.push({ text, p, at: Date.now(), early, queued: this.busy });
    if (!this.busy) void this.next();
  }

  // Starts fetching a line that is probably about to end. say() with the same text uses it.
  prefetch(text: string) {
    text = text.trim();
    if (!text || this.ahead?.text === text) return;
    this.discard();
    this.ahead = { text, p: this.fetch(text) };
  }

  private fetch(text: string) {
    const p = this.hooks.fetchAudio(text);
    p.catch(() => { /* reported when its turn comes */ });
    return p;
  }

  private discard() {
    this.ahead?.p.then((r) => r.body?.cancel().catch(() => {}), () => {});
    this.ahead = undefined;
  }

  stop() {
    this.gen++;
    this.queue = [];
    this.discard();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.cancel?.();
    // A line still being fetched may have kept the mic held from the line before it: let it go now
    // (switching the voice off must not leave the panel deaf for up to STALL_MS).
    this.speaking(false);
  }

  private on = false;
  private speaking(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.hooks.onSpeaking(on);
  }

  private async next() {
    const line = this.queue.shift();
    if (line === undefined) {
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
        line.p.then(done, fail).finally(() => clearTimeout(timer));
      });
      clearTimeout(letGo);
      if (gen !== this.gen) res.body?.cancel().catch(() => {}); // stopped meanwhile: don't download it
      else {
        const readyMs = Date.now() - line.at;
        this.speaking(true);
        await this.play(res, gen, () => {
          const { text, early, queued } = line;
          try { this.hooks.onTiming?.({ chars: text.length, early, queued, readyMs, soundMs: Date.now() - line.at }); } catch { /* logging only */ }
        });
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
  private async play(res: Response, gen: number, onSound: () => void) {
    const a = this.audio;
    let url = '';
    let watchdog: ReturnType<typeof setInterval> | undefined;
    try {
      await new Promise<void>((done, fail) => {
        this.cancel = done;
        a.onended = a.onpause = () => done();
        a.onerror = () => fail(new Error('Audio playback failed'));
        a.onplaying = () => { a.onplaying = null; onSound(); };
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
      a.onended = a.onpause = a.onerror = a.onplaying = null;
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
