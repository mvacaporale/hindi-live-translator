// Speaks finished Hindi translations aloud, one at a time, via /api/speak (ElevenLabs).
// While it speaks, the translator stops listening so the panel doesn't translate its own voice.

export interface SpeakerHooks {
  fetchAudio(text: string): Promise<Blob>;
  onSpeaking(on: boolean): void;
  onError(msg: string): void;
}

export class Speaker {
  private queue: string[] = [];
  private busy = false;
  private audio = new Audio();

  constructor(private hooks: SpeakerHooks) {}

  set volume(v: number) { this.audio.volume = Math.max(0, Math.min(1, v)); }

  say(text: string) {
    this.queue.push(text);
    if (!this.busy) void this.next();
  }

  stop() {
    this.queue = [];
    this.audio.pause();
    this.audio.removeAttribute('src');
  }

  private async next() {
    const text = this.queue.shift();
    if (text === undefined) {
      this.busy = false;
      this.hooks.onSpeaking(false);
      return;
    }
    this.busy = true;
    this.hooks.onSpeaking(true);
    try {
      const url = URL.createObjectURL(await this.hooks.fetchAudio(text));
      this.audio.src = url;
      await this.audio.play();
      await new Promise<void>((done) => {
        this.audio.onended = this.audio.onpause = this.audio.onerror = () => done();
      });
      URL.revokeObjectURL(url);
    } catch (e) {
      this.queue = [];
      this.hooks.onError((e as Error).message);
    }
    void this.next();
  }
}
