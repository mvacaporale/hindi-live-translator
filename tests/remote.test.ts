import { describe, expect, it, vi } from 'vitest';
import { cleanCmd, handleRemoteGet, handleRemotePost, isCode, memoryRemoteDb, newCode, type RemoteDb } from '../server/remote';
import { RemoteClient, RemoteHost, type Fetch } from '../src/remote';

const env = { APP_PASSCODE: 'chai', DATABASE_URL: 'postgres://x' };
const fast = { waitMs: 60, pollMs: 5 };
const q = (o: Record<string, string>) => new URLSearchParams(o);
const state = { status: 'listening', speak: false, present: true, line: null };

describe('remote endpoint', () => {
  it('passes the listening phone its lines and the paused line, trimmed to the last few', async () => {
    const db = memoryRemoteDb();
    const lines = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, who: 't', src: 'x', tr: 'य'.repeat(700), junk: 1 }));
    await handleRemotePost('chai', { code: '2468', state: { ...state, sid: 'abc', lines: [...lines, { id: 'bad' }], ahead: { who: 's', tr: 'Hello' } } }, env, () => db);
    const r = await handleRemoteGet('chai', q({ code: '2468', role: 'remote', v: '0' }), env, () => db, fast);
    const st = r.body.state as { sid: string; lines: { id: number; tr: string }[]; ahead: unknown };
    expect(st.sid).toBe('abc');
    expect(st.lines.map((l) => l.id)).toEqual([5, 6, 7, 8, 9]);
    expect(st.lines[0].tr).toHaveLength(600);
    expect(st.lines[0]).not.toHaveProperty('junk');
    expect(st.ahead).toEqual({ who: 's', tr: 'Hello' });
  });

  it('needs the passcode, a 4-digit code and a database', async () => {
    const db = memoryRemoteDb();
    expect((await handleRemoteGet('nope', q({ code: '1234' }), env, () => db, fast)).status).toBe(401);
    expect((await handleRemoteGet('chai', q({ code: '12' }), env, () => db, fast)).status).toBe(400);
    expect((await handleRemotePost('chai', { code: '1234', state }, { APP_PASSCODE: 'chai' })).status).toBe(503);
  });

  it('refuses a command when no laptop is on the code', async () => {
    const db = memoryRemoteDb();
    const r = await handleRemotePost('chai', { code: '1234', cmd: { do: 'next' } }, env, () => db);
    expect(r.status).toBe(404);
  });

  it('hands the phone’s commands to the laptop, in order, and only new ones', async () => {
    const db = memoryRemoteDb();
    const dbFor = () => db;
    await handleRemotePost('chai', { code: '1234', state }, env, dbFor);
    // A command from before the laptop started polling is not replayed.
    await handleRemotePost('chai', { code: '1234', cmd: { do: 'prev' } }, env, dbFor);
    const first = await handleRemoteGet('chai', q({ code: '1234', role: 'host' }), env, dbFor, fast);
    expect(first.body.cmds).toEqual([]);
    const after = String(first.body.last);
    await handleRemotePost('chai', { code: '1234', cmd: { do: 'next' } }, env, dbFor);
    await handleRemotePost('chai', { code: '1234', cmd: { do: 'type', text: '  hello class  ' } }, env, dbFor);
    const got = await handleRemoteGet('chai', q({ code: '1234', role: 'host', after }), env, dbFor, fast);
    expect((got.body.cmds as { cmd: unknown }[]).map((c) => c.cmd)).toEqual([{ do: 'next' }, { do: 'type', text: 'hello class' }]);
    const again = await handleRemoteGet('chai', q({ code: '1234', role: 'host', after: String(got.body.last) }), env, dbFor, fast);
    expect(again.body.cmds).toEqual([]);
    expect(again.body.remote).toBe(false); // no phone has asked for the state yet
  });

  it('long-polls: a waiting laptop gets a command as soon as it is sent', async () => {
    const db = memoryRemoteDb();
    await handleRemotePost('chai', { code: '4321', state }, env, () => db);
    const wait = handleRemoteGet('chai', q({ code: '4321', role: 'host', after: '0' }), env, () => db, { waitMs: 2000, pollMs: 5 });
    const t0 = Date.now();
    setTimeout(() => { void handleRemotePost('chai', { code: '4321', cmd: { do: 'voice', on: true } }, env, () => db); }, 30);
    const r = await wait;
    expect(Date.now() - t0).toBeLessThan(1000);
    expect((r.body.cmds as { cmd: unknown }[])[0].cmd).toEqual({ do: 'voice', on: true });
  });

  it('gives the phone the laptop’s newest state and says the laptop is there', async () => {
    const db = memoryRemoteDb();
    const none = await handleRemoteGet('chai', q({ code: '5555', role: 'remote', v: '0' }), env, () => db, fast);
    expect(none.body).toMatchObject({ host: false, state: null });
    await handleRemotePost('chai', { code: '5555', state: { ...state, line: { who: 't', src: 'Hi', tr: 'नमस्ते' } } }, env, () => db);
    const r = await handleRemoteGet('chai', q({ code: '5555', role: 'remote', v: '0' }), env, () => db, fast);
    expect(r.body).toMatchObject({ version: 1, host: true, state: { status: 'listening', line: { tr: 'नमस्ते' } } });
    // The laptop now sees the phone.
    const h = await handleRemoteGet('chai', q({ code: '5555', role: 'host', after: '0' }), env, () => db, fast);
    expect(h.body.remote).toBe(true);
  });

  it('reports a database failure as 502', async () => {
    const db: RemoteDb = { ...memoryRemoteDb(), touch: vi.fn().mockRejectedValue(new Error('down')) };
    expect((await handleRemoteGet('chai', q({ code: '1234' }), env, () => db, fast)).status).toBe(502);
  });

  it('only accepts known commands', () => {
    expect(cleanCmd({ do: 'next', extra: 1 })).toEqual({ do: 'next' });
    expect(cleanCmd({ do: 'listen' })).toBeNull();
    expect(cleanCmd({ do: 'type', text: '   ' })).toBeNull();
    expect(cleanCmd({ do: 'type', text: 'x'.repeat(900) })).toEqual({ do: 'type', text: 'x'.repeat(500) });
    expect(cleanCmd({ do: 'rm -rf' })).toBeNull();
    expect(cleanCmd({ do: 'listener', lane: 'hi' })).toEqual({ do: 'listener', lane: 'hi' });
    expect(cleanCmd({ do: 'listener', lane: null })).toEqual({ do: 'listener', lane: null });
    expect(cleanCmd({ do: 'listener', lane: 'fr' })).toBeNull();
    expect(cleanCmd({ do: 'speaking', on: true })).toEqual({ do: 'speaking', on: true });
    expect(isCode(newCode())).toBe(true);
  });
});

// The browser classes against the real handlers, through a fake fetch.
function fakeServer() {
  const db = memoryRemoteDb();
  const fetch: Fetch = async (url, init) => {
    const u = new URL(url, 'http://x');
    const pass = (init?.headers as Record<string, string>)['x-passcode'];
    const r = init?.method === 'POST'
      ? await handleRemotePost(pass, JSON.parse(String(init.body)), env, () => db)
      : await handleRemoteGet(pass, u.searchParams, env, () => db, { waitMs: 80, pollMs: 5 });
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  return fetch;
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); expect(ok()).toBe(true); };

describe('laptop and phone', () => {
  it('pair on a code: the phone sees the laptop and its commands reach it', async () => {
    const fetch = fakeServer();
    const cmds: unknown[] = [];
    let phoneSeen = false;
    const host = new RemoteHost({ fetch, passcode: () => 'chai', onCmd: (c) => cmds.push(c), onRemote: (on) => { phoneSeen = on; } });
    const views: { host: boolean; status?: string }[] = [];
    const client = new RemoteClient({ fetch, passcode: () => 'chai', onView: (v) => views.push({ host: v.host, status: v.state?.status }), onError: () => {} });
    host.start('2468', state);
    client.join('2468');
    await until(() => views.some((v) => v.host && v.status === 'listening'));
    await until(() => phoneSeen);
    expect(await client.send({ do: 'next' })).toBe(true);
    await until(() => cmds.length === 1);
    host.publish({ ...state, status: 'paused' });
    await until(() => views.some((v) => v.status === 'paused'));
    host.stop();
    client.leave();
    expect(cmds).toEqual([{ do: 'next' }]);
  });

  it('the phone is told when its passcode is wrong, and stops', async () => {
    const fetch = fakeServer();
    const onError = vi.fn();
    const client = new RemoteClient({ fetch, passcode: () => 'wrong', onView: () => {}, onError });
    client.join('1357');
    await until(() => onError.mock.calls.length > 0);
    expect(onError).toHaveBeenCalledWith('Wrong passcode.', true);
    expect(client.code).toBe('');
  });

  it('keeps going through a host crash page (plain-text 500), unlike the server saying it is not set up', async () => {
    const real = fakeServer();
    let crashes = 1;
    const fetch: Fetch = async (url, init) => {
      if (crashes > 0 && init?.method !== 'POST') { crashes--; return new Response('A server error has occurred', { status: 500 }); }
      return real(url, init);
    };
    const cmds: unknown[] = [];
    const host = new RemoteHost({ fetch, passcode: () => 'chai', onCmd: (c) => cmds.push(c), onRemote: () => {} });
    const client = new RemoteClient({ fetch: real, passcode: () => 'chai', onView: () => {}, onError: () => {} });
    host.start('8642', state);
    client.join('8642');
    await until(() => crashes === 0);
    expect(host.running).toBe(true);
    await until(() => cmds.length === 0 && host.running);
    await new Promise((r) => setTimeout(r, 1200)); // past the retry pause
    expect(await client.send({ do: 'next' })).toBe(true);
    await until(() => cmds.length === 1);
    host.stop();
    client.leave();
  });
});
