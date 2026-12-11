// A second phone that says one side of the translation aloud (the "listening phone"). The laptop
// (or the teacher's phone) still listens and translates; the listening phone joins its room in the
// phone remote (src/remote.ts) and speaks the finished lines of the side it picked, through its own
// speaker or headphones. So the Hindi can play on one device and the English on another.
//
// ListenerFeed runs on the listening phone: it picks out the lines to say from the laptop's state.
// ListenerLink runs on the laptop: it knows which side a phone is saying, so the laptop leaves that
// side to it, and keeps the laptop's mic shut while the phone's voice is in the room.
import type { Hear, HostState } from '../server/remoteCode';
import { LISTENER_BEAT_MS } from '../server/remoteCode';
export type { Hear };

// 't' lines were English, so their translation is Hindi; 's' lines the other way round.
export const lineLang = (who: string): Hear => (who === 't' ? 'hi' : 'en');

export class ListenerFeed {
  private sid: string | null = null; // null: no state seen yet
  private upTo = 0; // id of the newest line already taken (said or skipped)

  constructor(public lane: Hear | null = null) {}

  // The texts to say now. The first look never reads out the backlog; a new `sid` (the laptop
  // reloaded or started a new chat, and its ids started again) takes all its lines.
  take(st: HostState | null): string[] {
    if (!st) return [];
    const lines = st.lines ?? [];
    const top = lines.length ? lines[lines.length - 1].id : 0;
    const sid = st.sid ?? '';
    if (this.sid === null) { this.sid = sid; this.upTo = top; return []; }
    if (sid !== this.sid) { this.sid = sid; this.upTo = 0; }
    const fresh = lines.filter((l) => l.id > this.upTo);
    this.upTo = Math.max(this.upTo, top);
    if (!this.lane) return [];
    return fresh.filter((l) => l.tr && lineLang(l.who) === this.lane).map((l) => l.tr);
  }

  // The line in progress paused on the laptop: its text, to fetch the speech before it ends.
  ahead(st: HostState | null): string {
    const a = st?.ahead;
    return a && this.lane && a.tr && lineLang(a.who) === this.lane ? a.tr : '';
  }

  // Forget what was seen (leaving the room): the next first look starts from "now" again.
  reset() { this.sid = null; this.upTo = 0; }
}

// How long the laptop keeps its mic shut after handing a line over, waiting for the phone to say it
// started speaking (state long poll + speech fetch + the phone's message back). And the most it
// stays shut for one stretch of speech, in case the phone's "done" never arrives.
export const HANDOVER_MS = 4000;
export const SPEAK_CAP_MS = 30_000;

export class ListenerLink {
  private side: Hear | null = null;
  private at = 0;
  private talking = false; // the phone says it is speaking
  private waiting = false; // a line was handed over since it last started speaking
  private held = false;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private o: {
    onHold(on: boolean): void;
    onChange(lane: Hear | null): void;
    holdMic(): boolean; // the setting "pause my mic while the phone speaks"
    now?: () => number;
  }) {}

  private now() { return this.o.now?.() ?? Date.now(); }

  // The side a phone is saying, or null when none has said so lately.
  get lane(): Hear | null { return this.side && this.now() - this.at < LISTENER_BEAT_MS * 3 ? this.side : null; }

  heard(lane: Hear | null) {
    const before = this.lane;
    this.side = lane;
    this.at = this.now();
    if (!lane) this.release();
    if (this.lane !== before) this.o.onChange(this.lane);
  }

  // Called now and then: a phone that stopped checking in no longer counts.
  check() {
    if (this.side && !this.lane) { this.side = null; this.release(); this.o.onChange(null); }
  }

  // A line in the phone's side has just finished here: the phone will say it shortly.
  handOver() {
    if (!this.lane || !this.o.holdMic()) return;
    this.waiting = true;
    if (!this.talking) this.until(HANDOVER_MS);
  }

  speaking(on: boolean) {
    this.talking = on;
    if (on) { this.waiting = false; if (this.o.holdMic()) this.until(SPEAK_CAP_MS); }
    else if (this.waiting) this.until(HANDOVER_MS); // another line is still to come
    else this.release();
  }

  private until(ms: number) {
    clearTimeout(this.timer);
    this.setHeld(true);
    this.timer = setTimeout(() => { this.talking = this.waiting = false; this.setHeld(false); }, ms);
  }

  release() {
    clearTimeout(this.timer);
    this.talking = this.waiting = false;
    this.setHeld(false);
  }

  private setHeld(on: boolean) {
    if (on === this.held) return;
    this.held = on;
    this.o.onHold(on);
  }
}
