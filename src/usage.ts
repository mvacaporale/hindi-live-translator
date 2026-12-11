// Records what happens in class so accuracy and speed can be studied later (server/usage.ts
// stores it). Events wait in a queue that is saved in the browser, so nothing is lost while
// offline or before a database is connected; they are sent in batches every FLUSH_MS.
// Logging must never get in the way of captions: every failure here is swallowed.
import type { Lane, TranscriptEvent } from './transcript';
import type { UsageEvent } from '../server/usageSummary';

export const FLUSH_MS = 15_000;
const NO_DB_RETRY_MS = 5 * 60_000; // server has no database yet: try again much later
const BATCH = 200;
const MAX_QUEUE = 5000; // oldest events go first past this
const QUEUE_KEY = 'hlt-usage-queue';

// 'ok': saved. 'later': keep and retry (offline, no database, wrong passcode). 'drop': refused for good.
export type SendResult = 'ok' | 'later' | 'nodb' | 'drop';

export interface UsageStore {
  get(): string | null;
  set(v: string): void;
}

const localStore: UsageStore = {
  get: () => { try { return localStorage.getItem(QUEUE_KEY); } catch { return null; } },
  set: (v) => { try { localStorage.setItem(QUEUE_KEY, v); } catch { /* full or private window */ } },
};

const URGENT = new Set(['start', 'status', 'mic', 'mic_fallback', 'restarted', 'hidden', 'visible']);

export class UsageLog {
  enabled = true;
  private queue: UsageEvent[] = [];
  private sid = '';
  private sending = false;
  private pauseUntil = 0;

  constructor(
    private send: (events: UsageEvent[]) => Promise<SendResult>,
    private store: UsageStore = localStore,
    private now = () => Date.now(),
  ) {
    try { this.queue = JSON.parse(store.get() || '[]'); } catch { this.queue = []; }
    if (!Array.isArray(this.queue)) this.queue = [];
  }

  get pending() { return this.queue.length; }
  // Events not yet uploaded (all of them while no database is connected).
  unsent(): UsageEvent[] { return [...this.queue]; }
  get session() { return this.sid; }

  newSession(): string {
    this.sid = `${new Date(this.now()).toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 10)}`;
    return this.sid;
  }

  add(kind: string, data: Record<string, unknown> = {}) {
    if (!this.enabled || !this.sid) return;
    this.queue.push({ sid: this.sid, t: new Date(this.now()).toISOString(), kind, data });
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
    // Saved right away, so a crash or reload (Android can restart the app) keeps what led up to it.
    // Frequent kinds are saved at most once a second.
    if (URGENT.has(kind)) this.save();
    else if (!this.saveTimer) this.saveTimer = setTimeout(() => { this.saveTimer = undefined; this.save(); }, 1000);
  }
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  // Turning logging off also forgets anything not yet sent.
  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on) { this.queue = []; this.save(); }
  }

  save() { this.store.set(JSON.stringify(this.queue)); }

  async flush() {
    if (this.sending || !this.queue.length || this.now() < this.pauseUntil) return;
    this.sending = true;
    try {
      while (this.queue.length) {
        const batch = this.queue.slice(0, BATCH);
        let r: SendResult;
        try { r = await this.send(batch); } catch { r = 'later'; }
        if (r === 'later' || r === 'nodb') {
          if (r === 'nodb') this.pauseUntil = this.now() + NO_DB_RETRY_MS;
          break;
        }
        this.queue.splice(0, batch.length); // 'ok' or 'drop'
      }
    } finally {
      this.sending = false;
      this.save();
    }
  }
}

// Follows each lane's raw output (before the caption logic picks a winner), so later analysis
// can see what each lane heard and said, including echoes and speech that never got translated.
// firstSaidMs: from the lane's first heard words to its first translated words.
interface LaneRecord {
  lane: Lane;
  heard: string;
  said: string;
  firstSaidMs: number | null;
  ms: number; // first event to line end
}

export class LaneTracker {
  private cur: Partial<Record<Lane, { heard: string; said: string; t0: number; firstSaid?: number }>> = {};

  constructor(private out: (r: LaneRecord) => void, private now = () => Date.now()) {}

  on(ev: TranscriptEvent) {
    if (ev.type === 'clear' || ev.type === 'typed' || ev.type === 'clip') return; // typed and recorded lines are logged as lines, not lanes
    const c = this.cur[ev.lane];
    if (ev.type === 'turn') {
      if (!c) return;
      delete this.cur[ev.lane];
      const t = this.now();
      this.out({
        lane: ev.lane,
        heard: c.heard.replace(/\s+/g, ' ').trim(),
        said: c.said.replace(/\s+/g, ' ').trim(),
        firstSaidMs: c.firstSaid === undefined ? null : c.firstSaid - c.t0,
        ms: t - c.t0,
      });
      return;
    }
    const s = c ?? (this.cur[ev.lane] = { heard: '', said: '', t0: this.now() });
    if (ev.type === 'input') s.heard += ev.text;
    else {
      s.said += ev.text;
      s.firstSaid ??= this.now();
    }
  }
}

// A chat cuts off long pastes, so "Copy" keeps only the newest sessions that fit in maxChars
// (at least the newest one, whatever its size). Sessions and events stay oldest first.
const PASTE_CHARS = 20_000;
export function recentForPaste<S extends { sid: string }, E extends { sid: string }>(
  body: { sessions: S[]; events: E[] }, maxChars = PASTE_CHARS,
): { sessions: S[]; events: E[] } {
  const keep: S[] = [];
  let size = 0;
  for (const s of [...body.sessions].reverse()) {
    const n = JSON.stringify(s).length + JSON.stringify(body.events.filter((e) => e.sid === s.sid)).length;
    if (keep.length && size + n > maxChars) break;
    keep.unshift(s);
    size += n;
  }
  const ids = new Set(keep.map((s) => s.sid));
  return { sessions: keep, events: body.events.filter((e) => ids.has(e.sid)) };
}
