// Phone remote: a phone joins the laptop's "room" with a 4-digit code and sends it commands
// (next/previous slide, pause/resume, voice on/off, a typed line). The laptop stays the one that
// listens and casts; it publishes a small state (listening? voice on? latest line) for the phone.
//
// Vercel functions can't hold a socket open between devices, so both sides long-poll: a GET waits
// up to WAIT_MS, checking the room every POLL_MS, and returns as soon as there is something new.
// Rooms live in the same Neon database as the usage log (DATABASE_URL). Without one the endpoint
// answers 503, except on the Vite dev server, which keeps rooms in memory (one process).
// Used by the Vercel function (api/remote.ts) and the Vite dev server.
import { neon } from '@neondatabase/serverless';
import { isCode, isHear, type Command, type HostState, type SharedLine } from './remoteCode.js';
export { isCode, newCode } from './remoteCode.js';

interface RemoteEnv {
  APP_PASSCODE?: string;
  DATABASE_URL?: string;
}

interface StoredCmd { id: number; cmd: Command }

export interface RemoteDb {
  addCmd(code: string, cmd: Command): Promise<number>;
  cmdsAfter(code: string, after: number): Promise<StoredCmd[]>;
  lastCmdId(code: string): Promise<number>;
  setState(code: string, state: HostState): Promise<number>; // returns the new version
  getState(code: string): Promise<{ version: number; state: HostState; hostSeen: number; remoteSeen: number } | null>;
  touch(code: string, who: 'host' | 'remote'): Promise<void>;
}

const WAIT_MS = 20_000;
const POLL_MS = 350;
const MAX_TYPE = 500;
const MAX_LINES = 6;


export function cleanCmd(c: unknown): Command | null {
  if (!c || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>;
  switch (o.do) {
    case 'next': case 'prev': return { do: o.do };
    case 'clip': {
      const src = typeof o.src === 'string' ? o.src.trim().slice(0, 1000) : '';
      const tr = typeof o.tr === 'string' ? o.tr.trim().slice(0, 1000) : '';
      return (o.who === 't' || o.who === 's') && src && tr ? { do: 'clip', who: o.who, src, tr } : null;
    }
    case 'listen': case 'voice': case 'speaking': case 'recording': return typeof o.on === 'boolean' ? { do: o.do, on: o.on } : null;
    case 'listener': return isHear(o.lane) || o.lane === null ? { do: 'listener', lane: o.lane } : null;
    case 'type': {
      const text = typeof o.text === 'string' ? o.text.trim().slice(0, MAX_TYPE) : '';
      return text ? { do: 'type', text } : null;
    }
    default: return null;
  }
}

function cleanState(s: unknown): HostState | null {
  if (!s || typeof s !== 'object') return null;
  const o = s as Record<string, unknown>;
  if (typeof o.status !== 'string' || o.status.length > 32) return null;
  const l = o.line as Record<string, unknown> | null | undefined;
  const line = l && typeof l === 'object'
    ? { who: String(l.who ?? '').slice(0, 4), src: String(l.src ?? '').slice(0, 600), tr: String(l.tr ?? '').slice(0, 600) }
    : null;
  const out: HostState = { status: o.status, speak: !!o.speak, present: !!o.present, line };
  if (typeof o.sid === 'string') out.sid = o.sid.slice(0, 16);
  if (Array.isArray(o.lines)) {
    out.lines = o.lines.slice(-MAX_LINES).flatMap((x): SharedLine[] => {
      const v = (x ?? {}) as Record<string, unknown>;
      if (typeof v.id !== 'number' || !Number.isFinite(v.id)) return [];
      return [{ id: v.id, who: String(v.who ?? '').slice(0, 4), src: String(v.src ?? '').slice(0, 600), tr: String(v.tr ?? '').slice(0, 600), ...(v.typed ? { typed: true } : {}) }];
    });
  }
  const a = o.ahead as Record<string, unknown> | null | undefined;
  if (a && typeof a === 'object') out.ahead = { who: String(a.who ?? '').slice(0, 4), tr: String(a.tr ?? '').slice(0, 600) };
  return out;
}

const SCHEMA = [
  `create table if not exists remote_rooms (
     code text primary key,
     version bigint not null default 0,
     state jsonb not null default '{}',
     host_seen timestamptz,
     remote_seen timestamptz)`,
  `create table if not exists remote_cmds (
     id bigserial primary key,
     code text not null,
     cmd jsonb not null,
     t timestamptz not null default now())`,
  'create index if not exists remote_cmds_code on remote_cmds (code, id)',
];

export function neonRemoteDb(url: string): RemoteDb {
  const sql = neon(url);
  let ready: Promise<unknown> | undefined;
  const init = () => (ready ??= (async () => { for (const q of SCHEMA) await sql.query(q); })().catch((e) => { ready = undefined; throw e; }));
  const ms = (t: unknown) => (t ? new Date(t as string).getTime() : 0);
  return {
    async addCmd(code, cmd) {
      await init();
      const rows = await sql.query('insert into remote_cmds (code, cmd) values ($1, $2) returning id', [code, JSON.stringify(cmd)]);
      // Old commands are never read again; drop them now and then.
      if (Math.random() < 0.05) await sql.query("delete from remote_cmds where t < now() - interval '1 day'");
      return Number((rows as { id: string }[])[0].id);
    },
    async cmdsAfter(code, after) {
      await init();
      const rows = await sql.query('select id, cmd from remote_cmds where code = $1 and id > $2 order by id limit 50', [code, after]);
      return (rows as { id: string; cmd: Command }[]).map((r) => ({ id: Number(r.id), cmd: r.cmd }));
    },
    async lastCmdId(code) {
      await init();
      const rows = await sql.query('select coalesce(max(id), 0) as id from remote_cmds where code = $1', [code]);
      return Number((rows as { id: string }[])[0].id);
    },
    async setState(code, state) {
      await init();
      const rows = await sql.query(
        `insert into remote_rooms (code, version, state, host_seen) values ($1, 1, $2, now())
         on conflict (code) do update set version = remote_rooms.version + 1, state = $2, host_seen = now()
         returning version`,
        [code, JSON.stringify(state)],
      );
      return Number((rows as { version: string }[])[0].version);
    },
    async getState(code) {
      await init();
      const rows = await sql.query('select version, state, host_seen, remote_seen from remote_rooms where code = $1', [code]);
      const r = (rows as { version: string; state: HostState; host_seen: unknown; remote_seen: unknown }[])[0];
      return r ? { version: Number(r.version), state: r.state, hostSeen: ms(r.host_seen), remoteSeen: ms(r.remote_seen) } : null;
    },
    async touch(code, who) {
      await init();
      const col = who === 'host' ? 'host_seen' : 'remote_seen';
      await sql.query(`insert into remote_rooms (code, ${col}) values ($1, now()) on conflict (code) do update set ${col} = now()`, [code]);
    },
  };
}

// One process only: the Vite dev server and tests.
export function memoryRemoteDb(now = () => Date.now()): RemoteDb {
  let nextId = 1;
  const cmds: (StoredCmd & { code: string })[] = [];
  const rooms = new Map<string, { version: number; state: HostState; hostSeen: number; remoteSeen: number }>();
  const room = (code: string) => {
    let r = rooms.get(code);
    if (!r) rooms.set(code, (r = { version: 0, state: { status: 'idle', speak: false, present: false }, hostSeen: 0, remoteSeen: 0 }));
    return r;
  };
  return {
    async addCmd(code, cmd) { const id = nextId++; cmds.push({ id, code, cmd }); return id; },
    async cmdsAfter(code, after) { return cmds.filter((c) => c.code === code && c.id > after).map(({ id, cmd }) => ({ id, cmd })); },
    async lastCmdId(code) { return cmds.filter((c) => c.code === code).reduce((m, c) => Math.max(m, c.id), 0); },
    async setState(code, state) { const r = room(code); r.state = state; r.hostSeen = now(); return ++r.version; },
    async getState(code) { const r = rooms.get(code); return r ? { ...r } : null; },
    async touch(code, who) { room(code)[who === 'host' ? 'hostSeen' : 'remoteSeen'] = now(); },
  };
}

interface RemoteResult { status: number; body: Record<string, unknown> }
type DbFor = (env: RemoteEnv) => RemoteDb | null;
const neonFor: DbFor = (env) => (env.DATABASE_URL ? neonRemoteDb(env.DATABASE_URL) : null);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// A device counts as connected if it asked within this long (a long poll is at most WAIT_MS).
const SEEN_MS = WAIT_MS + 15_000;

function gate(passcode: string | null, code: unknown, env: RemoteEnv, dbFor: DbFor): RemoteResult | RemoteDb {
  if (!env.APP_PASSCODE) return { status: 500, body: { error: 'Server is missing APP_PASSCODE.' } };
  if (passcode !== env.APP_PASSCODE) return { status: 401, body: { error: 'Wrong passcode.' } };
  if (!isCode(code)) return { status: 400, body: { error: 'The code is 4 digits.' } };
  const db = dbFor(env);
  return db ?? { status: 503, body: { error: 'The phone remote needs the database (DATABASE_URL).' } };
}
const isResult = (x: RemoteResult | RemoteDb): x is RemoteResult => 'status' in x;

// POST { code, cmd } from the phone, or { code, state } from the laptop.
export async function handleRemotePost(
  passcode: string | null,
  body: unknown,
  env: RemoteEnv,
  dbFor: DbFor = neonFor,
): Promise<RemoteResult> {
  const b = (body ?? {}) as Record<string, unknown>;
  const db = gate(passcode, b.code, env, dbFor);
  if (isResult(db)) return db;
  const code = b.code as string;
  try {
    if ('cmd' in b) {
      const cmd = cleanCmd(b.cmd);
      if (!cmd) return { status: 400, body: { error: 'Unknown command.' } };
      const room = await db.getState(code);
      // Refuse rather than queue: a command for a laptop that isn't there would fire much later.
      if (!room || Date.now() - room.hostSeen > SEEN_MS) return { status: 404, body: { error: 'The laptop isn’t connected to this code.' } };
      return { status: 200, body: { id: await db.addCmd(code, cmd) } };
    }
    const state = cleanState(b.state);
    if (!state) return { status: 400, body: { error: 'Send a cmd or a state.' } };
    return { status: 200, body: { version: await db.setState(code, state) } };
  } catch (e) {
    return { status: 502, body: { error: `Remote failed: ${(e as Error).message}` } };
  }
}

// GET ?code=1234&role=host&after=N  -> laptop: commands after id N (after=-1: just the latest id)
// GET ?code=1234&role=remote&v=N    -> phone: the laptop's state once its version is above N
// Both wait up to WAIT_MS for news, and say whether the other side is connected.
export async function handleRemoteGet(
  passcode: string | null,
  params: URLSearchParams,
  env: RemoteEnv,
  dbFor: DbFor = neonFor,
  opts: { waitMs?: number; pollMs?: number; signal?: AbortSignal } = {},
): Promise<RemoteResult> {
  const code = params.get('code');
  const db = gate(passcode, code, env, dbFor);
  if (isResult(db)) return db;
  const role = params.get('role') === 'host' ? 'host' : 'remote';
  const waitMs = opts.waitMs ?? WAIT_MS, pollMs = opts.pollMs ?? POLL_MS;
  const until = Date.now() + waitMs;
  try {
    await db.touch(code!, role);
    if (role === 'host') {
      const after = Number(params.get('after') ?? -1);
      if (!(after >= 0)) return { status: 200, body: { cmds: [], last: await db.lastCmdId(code!), remote: false } };
      for (;;) {
        const cmds = await db.cmdsAfter(code!, after);
        if (cmds.length || Date.now() >= until || opts.signal?.aborted) {
          const room = await db.getState(code!);
          const remote = !!room && Date.now() - room.remoteSeen < SEEN_MS;
          return { status: 200, body: { cmds, last: cmds.length ? cmds[cmds.length - 1].id : after, remote } };
        }
        await sleep(pollMs);
      }
    }
    const v = Number(params.get('v') ?? 0) || 0;
    for (;;) {
      const room = await db.getState(code!);
      const host = !!room && room.version > 0 && Date.now() - room.hostSeen < SEEN_MS;
      if ((room && room.version > v) || Date.now() >= until || opts.signal?.aborted) {
        return { status: 200, body: { version: room?.version ?? 0, state: room && room.version ? room.state : null, host } };
      }
      await sleep(pollMs);
    }
  } catch (e) {
    return { status: 502, body: { error: `Remote failed: ${(e as Error).message}` } };
  }
}
