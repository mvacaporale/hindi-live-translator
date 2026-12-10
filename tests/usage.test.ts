import { describe, expect, it, vi } from 'vitest';
import { handleLogRequest, handleUsageRequest, summarize, type StoredEvent, type UsageDb, type UsageEvent } from '../server/usage';
import { LaneTracker, recentForPaste, UsageLog, type SendResult, type UsageStore } from '../src/usage';

const env = { APP_PASSCODE: 'chai', DATABASE_URL: 'postgres://x' };
const fakeDb = (rows: StoredEvent[] = []) => {
  const db: UsageDb & { saved: StoredEvent[] } = {
    saved: [],
    insert: vi.fn(async (es: StoredEvent[]) => { db.saved.push(...es); }),
    since: vi.fn(async () => rows),
  };
  return db;
};
const ev = (kind: string, data: Record<string, unknown> = {}, t = '2026-12-03T10:00:00.000Z', sid = 's1') => ({ sid, t, kind, data });

describe('log endpoint', () => {
  it('refuses a wrong passcode', async () => {
    const db = fakeDb();
    const r = await handleLogRequest('nope', { events: [ev('start')] }, env, () => db);
    expect(r.status).toBe(401);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('answers 503 without a database, so the panel keeps its events', async () => {
    const r = await handleLogRequest('chai', { events: [ev('start')] }, { APP_PASSCODE: 'chai' });
    expect(r.status).toBe(503);
  });

  it('saves valid events and skips malformed ones', async () => {
    const db = fakeDb();
    const long = 'a'.repeat(5000);
    const r = await handleLogRequest('chai', {
      events: [ev('line', { src: long, who: 't' }), { sid: 's1', kind: 'BAD KIND', t: 'x' }, { kind: 'start' }],
    }, env, () => db);
    expect(r).toEqual({ status: 200, body: { saved: 1, skipped: 2 } });
    expect((db.saved[0].data.src as string).length).toBe(2000);
  });

  it('refuses an empty or oversized batch', async () => {
    expect((await handleLogRequest('chai', {}, env, () => fakeDb())).status).toBe(400);
    expect((await handleLogRequest('chai', { events: Array(501).fill(ev('x')) }, env, () => fakeDb())).status).toBe(400);
  });

  it('reports a database failure as 502', async () => {
    const db = fakeDb();
    db.insert = vi.fn().mockRejectedValue(new Error('down'));
    const r = await handleLogRequest('chai', { events: [ev('start')] }, env, () => db);
    expect(r.status).toBe(502);
  });
});

describe('usage export', () => {
  it('returns events with a per-session summary', async () => {
    const rows = [
      ev('start', {}, '2026-12-03T10:00:00.000Z'),
      ev('lane', { lane: 'hi', heard: 'hello', said: 'नमस्ते', firstSaidMs: 900 }, '2026-12-03T10:00:05.000Z'),
      ev('lane', { lane: 'en', heard: 'hello', said: '', firstSaidMs: null }, '2026-12-03T10:00:05.000Z'),
      ev('line', { who: 't' }, '2026-12-03T10:00:05.000Z'),
      ev('line', { who: 's' }, '2026-12-03T10:00:09.000Z'),
      ev('status', { status: 'reconnecting' }, '2026-12-03T10:01:00.000Z'),
      ev('flag', { why: 'translation' }, '2026-12-03T10:02:00.000Z'),
      ev('status', { status: 'error', detail: 'Connection keeps dropping' }, '2026-12-03T10:03:00.000Z'),
    ];
    const r = await handleUsageRequest('chai', '3', env, () => fakeDb(rows));
    expect(r.status).toBe(200);
    expect(r.body.events).toHaveLength(8);
    expect(r.body.sessions).toEqual([{
      sid: 's1', start: rows[0].t, end: rows[7].t, minutes: 3,
      lines: { you: 1, class: 1 }, medianFirstWordsMs: 900, reconnects: 1, stalls: 0,
      errors: ['Connection keeps dropping'], flagged: 1,
    }]);
  });

  it('needs the passcode', async () => {
    expect((await handleUsageRequest(null, '7', env, () => fakeDb())).status).toBe(401);
  });

  it('summarizes separate sessions separately', () => {
    const s = summarize([ev('start', {}, undefined, 'a'), ev('start', {}, undefined, 'b')]);
    expect(s.map((x) => x.sid)).toEqual(['a', 'b']);
  });
});

const memStore = (init: string | null = null): UsageStore & { v: string | null } => {
  const s = { v: init, get: () => s.v, set: (v: string) => { s.v = v; } };
  return s;
};

describe('UsageLog', () => {
  it('records nothing before a session starts', () => {
    const log = new UsageLog(vi.fn(), memStore());
    log.add('status', { status: 'idle' });
    expect(log.pending).toBe(0);
  });

  it('sends queued events and clears them once saved', async () => {
    const send = vi.fn(async (_e: UsageEvent[]): Promise<SendResult> => 'ok');
    const store = memStore();
    const log = new UsageLog(send, store);
    log.newSession();
    log.add('start');
    log.add('line', { tr: 'नमस्ते' });
    await log.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toHaveLength(2);
    expect(log.pending).toBe(0);
    expect(store.v).toBe('[]');
  });

  it('keeps events (and saves them in the browser) when sending fails', async () => {
    const store = memStore();
    const log = new UsageLog(async () => { throw new Error('offline'); }, store);
    log.newSession();
    log.add('start');
    await log.flush();
    expect(log.pending).toBe(1);
    // A reload picks the queue back up.
    const again = new UsageLog(vi.fn(async (_e: UsageEvent[]): Promise<SendResult> => 'ok'), store);
    expect(again.pending).toBe(1);
  });

  it('waits a few minutes before retrying when no database is connected', async () => {
    let now = 0;
    const send = vi.fn(async (): Promise<SendResult> => 'nodb');
    const log = new UsageLog(send, memStore(), () => now);
    log.newSession();
    log.add('start');
    await log.flush();
    now = 60_000;
    await log.flush();
    expect(send).toHaveBeenCalledTimes(1);
    now = 6 * 60_000;
    await log.flush();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('sends big backlogs in batches', async () => {
    const send = vi.fn(async (_e: UsageEvent[]): Promise<SendResult> => 'ok');
    const log = new UsageLog(send, memStore());
    log.newSession();
    for (let i = 0; i < 450; i++) log.add('line', { i });
    await log.flush();
    expect(send.mock.calls.map((c) => c[0].length)).toEqual([200, 200, 50]);
  });

  it('turning it off records nothing and forgets the unsent queue', () => {
    const store = memStore();
    const log = new UsageLog(vi.fn(), store);
    log.newSession();
    log.add('start');
    log.setEnabled(false);
    log.add('line');
    expect(log.pending).toBe(0);
    expect(store.v).toBe('[]');
  });

  it('hands over unsent events for a download when no database is connected', () => {
    const log = new UsageLog(vi.fn(), memStore());
    log.newSession();
    log.add('flag', { note: 'पानी' });
    expect(log.unsent().map((e) => e.kind)).toEqual(['flag']);
  });

  it('survives a corrupt saved queue', () => {
    expect(new UsageLog(vi.fn(), memStore('{nope')).pending).toBe(0);
  });
});

describe('LaneTracker', () => {
  it('reports what each lane heard and said, with time to first translated words', () => {
    let now = 1000;
    const out = vi.fn();
    const t = new LaneTracker(out, () => now);
    t.on({ type: 'input', lane: 'hi', text: 'Good ' });
    now = 1400;
    t.on({ type: 'input', lane: 'hi', text: 'morning' });
    now = 1900;
    t.on({ type: 'output', lane: 'hi', text: 'सुप्रभात' });
    now = 3000;
    t.on({ type: 'turn', lane: 'hi' });
    t.on({ type: 'turn', lane: 'en' }); // nothing heard on this lane: no record
    expect(out).toHaveBeenCalledTimes(1);
    expect(out).toHaveBeenCalledWith({ lane: 'hi', heard: 'Good morning', said: 'सुप्रभात', firstSaidMs: 900, ms: 2000 });
  });

  it('reports speech that never got a translation', () => {
    const out = vi.fn();
    const t = new LaneTracker(out, () => 0);
    t.on({ type: 'input', lane: 'en', text: 'कुछ' });
    t.on({ type: 'turn', lane: 'en' });
    expect(out.mock.calls[0][0]).toMatchObject({ heard: 'कुछ', said: '', firstSaidMs: null });
  });
});

describe('recentForPaste', () => {
  const big = 'x'.repeat(400);
  const body = {
    sessions: [{ sid: 'a' }, { sid: 'b' }, { sid: 'c' }],
    events: [ev('line', { t: big }, undefined, 'a'), ev('line', { t: big }, undefined, 'b'), ev('line', { t: big }, undefined, 'c')],
  };
  it('keeps the newest sessions that fit, oldest first', () => {
    const r = recentForPaste(body, 1100);
    expect(r.sessions.map((s) => s.sid)).toEqual(['b', 'c']);
    expect(r.events.map((e) => e.sid)).toEqual(['b', 'c']);
  });
  it('always keeps the newest session even when it alone is too big', () => {
    expect(recentForPaste(body, 10).sessions.map((s) => s.sid)).toEqual(['c']);
  });
});
