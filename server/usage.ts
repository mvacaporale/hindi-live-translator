// Usage log: the panel sends what happened in class (captions, timings, reconnects, errors,
// lines marked wrong) so accuracy and speed can be studied later. Stored in a private Postgres
// (Neon) table when DATABASE_URL is set; without it the endpoints answer 503 and the panel keeps
// its events in the browser until a database is connected. Audio is never sent or stored.
// Used by the Vercel functions (api/log.ts, api/usage.ts) and the Vite dev server.
import { neon } from '@neondatabase/serverless';

export interface UsageEnv {
  APP_PASSCODE?: string;
  DATABASE_URL?: string;
}

export interface UsageEvent {
  sid: string; // one id per listening session (Start listening → page closed or stopped)
  t: string; // ISO time on the device
  kind: string;
  data?: Record<string, unknown>;
}

export interface StoredEvent extends UsageEvent { data: Record<string, unknown> }

// The two queries the endpoints need, so tests can swap in a fake.
export interface UsageDb {
  insert(events: StoredEvent[]): Promise<void>;
  since(from: Date): Promise<StoredEvent[]>;
}

export const MAX_EVENTS = 500;
const MAX_TEXT = 2000;
const MAX_DATA = 8000;

const SCHEMA = [
  `create table if not exists usage_events (
     id bigserial primary key,
     sid text not null,
     t timestamptz not null,
     kind text not null,
     data jsonb not null default '{}',
     received_at timestamptz not null default now())`,
  'create index if not exists usage_events_t on usage_events (t)',
  'create index if not exists usage_events_sid on usage_events (sid)',
];

export function neonDb(url: string): UsageDb {
  const sql = neon(url);
  let ready: Promise<unknown> | undefined;
  const init = () => (ready ??= (async () => { for (const q of SCHEMA) await sql.query(q); })().catch((e) => { ready = undefined; throw e; }));
  return {
    async insert(events) {
      await init();
      // One statement for the whole batch: unnest the parallel arrays.
      await sql.query(
        `insert into usage_events (sid, t, kind, data)
         select * from unnest($1::text[], $2::timestamptz[], $3::text[], $4::jsonb[])`,
        [events.map((e) => e.sid), events.map((e) => e.t), events.map((e) => e.kind), events.map((e) => JSON.stringify(e.data))],
      );
    },
    async since(from) {
      await init();
      const rows = await sql.query('select sid, t, kind, data from usage_events where t >= $1 order by t, id', [from.toISOString()]);
      return (rows as { sid: string; t: Date | string; kind: string; data: Record<string, unknown> }[])
        .map((r) => ({ sid: r.sid, t: new Date(r.t).toISOString(), kind: r.kind, data: r.data }));
    },
  };
}

// Strings are capped so a runaway caption can't fill the table.
function clean(e: unknown): StoredEvent | null {
  if (!e || typeof e !== 'object') return null;
  const { sid, t, kind, data } = e as Record<string, unknown>;
  if (typeof sid !== 'string' || !sid || sid.length > 64) return null;
  if (typeof kind !== 'string' || !/^[a-z_]{1,32}$/.test(kind)) return null;
  const time = typeof t === 'string' ? new Date(t) : null;
  if (!time || isNaN(time.getTime())) return null;
  const d: Record<string, unknown> = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [k, v] of Object.entries(data)) d[k] = typeof v === 'string' ? v.slice(0, MAX_TEXT) : v;
  }
  if (JSON.stringify(d).length > MAX_DATA) return null;
  return { sid, t: time.toISOString(), kind, data: d };
}

export interface UsageResult { status: number; body: Record<string, unknown> }

function gate(passcode: string | null, env: UsageEnv): UsageResult | null {
  if (!env.APP_PASSCODE) return { status: 500, body: { error: 'Server is missing APP_PASSCODE.' } };
  if (passcode !== env.APP_PASSCODE) return { status: 401, body: { error: 'Wrong passcode.' } };
  if (!env.DATABASE_URL) return { status: 503, body: { error: 'No usage database connected (DATABASE_URL).' } };
  return null;
}

export async function handleLogRequest(
  passcode: string | null,
  body: unknown,
  env: UsageEnv,
  db: (url: string) => UsageDb = neonDb,
): Promise<UsageResult> {
  const refused = gate(passcode, env);
  if (refused) return refused;
  const list = (body as { events?: unknown })?.events;
  if (!Array.isArray(list) || list.length > MAX_EVENTS) return { status: 400, body: { error: `Send 1 to ${MAX_EVENTS} events.` } };
  const events = list.map(clean).filter((e): e is StoredEvent => !!e);
  try {
    if (events.length) await db(env.DATABASE_URL!).insert(events);
    return { status: 200, body: { saved: events.length, skipped: list.length - events.length } };
  } catch (e) {
    return { status: 502, body: { error: `Could not save the usage log: ${(e as Error).message}` } };
  }
}

export async function handleUsageRequest(
  passcode: string | null,
  days: string | null,
  env: UsageEnv,
  db: (url: string) => UsageDb = neonDb,
): Promise<UsageResult> {
  const refused = gate(passcode, env);
  if (refused) return refused;
  const n = Math.min(365, Math.max(1, Number(days) || 7));
  try {
    const events = await db(env.DATABASE_URL!).since(new Date(Date.now() - n * 86_400_000));
    return { status: 200, body: { days: n, sessions: summarize(events), events } };
  } catch (e) {
    return { status: 502, body: { error: `Could not read the usage log: ${(e as Error).message}` } };
  }
}

export interface SessionSummary {
  sid: string;
  start: string;
  end: string;
  minutes: number;
  lines: { you: number; class: number };
  medianFirstWordsMs: number | null; // speech heard → first translated words on screen
  reconnects: number;
  errors: string[];
  flagged: number;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// One row per session, for a quick look before digging into the events.
export function summarize(events: StoredEvent[]): SessionSummary[] {
  const by = new Map<string, StoredEvent[]>();
  for (const e of events) by.set(e.sid, [...(by.get(e.sid) || []), e]);
  return [...by.entries()].map(([sid, es]) => {
    const lines = es.filter((e) => e.kind === 'line');
    const lanes = es.filter((e) => e.kind === 'lane');
    const start = es[0].t, end = es[es.length - 1].t;
    return {
      sid,
      start,
      end,
      minutes: Math.round((Date.parse(end) - Date.parse(start)) / 6000) / 10,
      lines: { you: lines.filter((e) => e.data.who === 't').length, class: lines.filter((e) => e.data.who === 's').length },
      medianFirstWordsMs: median(lanes.map((e) => e.data.firstSaidMs).filter((x): x is number => typeof x === 'number')),
      reconnects: es.filter((e) => e.kind === 'status' && e.data.status === 'reconnecting').length,
      errors: es.filter((e) => e.kind === 'error' || (e.kind === 'status' && e.data.status === 'error'))
        .map((e) => String(e.data.message ?? e.data.detail ?? '')),
      flagged: es.filter((e) => e.kind === 'flag').length,
    };
  });
}
