// Phone remote, browser side (server/remote.ts has the room). The laptop runs a RemoteHost: it
// long-polls for the phone's commands and publishes its state. The phone runs a RemoteClient: it
// long-polls for that state and sends commands. Both keep going through network blips (class
// Wi-Fi is flaky) with a growing pause between failed attempts, and stop only when told to.
import type { Command, HostState } from '../server/remoteCode';
import { refused } from './http';
export type { Command, HostState };

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const backoff = (fails: number) => Math.min(10_000, 500 * 2 ** Math.min(fails, 5));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// A long poll answers within ~20 s; one that answers at once every time (a proxy or server that
// doesn't wait) must not turn into a tight loop.
const MIN_GAP_MS = 300;

interface Common { fetch: Fetch; passcode: () => string }

export class RemoteHost {
  private run = 0;
  private after = -1;
  private pending: HostState | null = null;
  private sending = false;
  code = '';
  remote = false; // a phone has asked recently

  constructor(private o: Common & {
    onCmd: (cmd: Command) => void;
    onRemote: (connected: boolean) => void;
    onError?: (msg: string) => void;
  }) {}

  get running() { return this.run > 0 && !!this.code; }

  start(code: string, state: HostState) {
    this.stop();
    this.code = code;
    this.after = -1; // commands sent before the laptop joined are ignored
    const run = ++this.run;
    this.publish(state);
    void this.loop(run);
  }

  stop() {
    this.run++;
    this.code = '';
    this.pending = null;
    if (this.remote) { this.remote = false; this.o.onRemote(false); }
  }

  // Sends the newest state; calls made while one is in flight collapse into one.
  publish(state: HostState) {
    if (!this.code) return;
    this.pending = state;
    if (!this.sending) void this.flush();
  }

  private async flush() {
    this.sending = true;
    let fails = 0;
    while (this.pending && this.code) {
      const state = this.pending;
      this.pending = null;
      try {
        const r = await this.o.fetch('/api/remote', {
          method: 'POST',
          headers: { 'x-passcode': this.o.passcode(), 'content-type': 'application/json' },
          body: JSON.stringify({ code: this.code, state }),
        });
        if (!r.ok && r.status >= 500) throw new Error(`state ${r.status}`);
        fails = 0;
      } catch {
        this.pending ??= state;
        await sleep(backoff(fails++));
      }
    }
    this.sending = false;
  }

  private async loop(run: number) {
    let fails = 0;
    while (run === this.run) {
      const t0 = Date.now();
      try {
        const r = await this.o.fetch(`/api/remote?role=host&code=${this.code}&after=${this.after}`, { headers: { 'x-passcode': this.o.passcode() } });
        const body = await r.json().catch(() => ({}));
        if (run !== this.run) return;
        if (!r.ok) {
          this.o.onError?.(body.error || `Remote failed (${r.status})`);
          if (refused(r.status, body, [401, 503, 500])) { this.stop(); return; }
          throw new Error(body.error);
        }
        fails = 0;
        this.after = body.last;
        if (!!body.remote !== this.remote) { this.remote = !!body.remote; this.o.onRemote(this.remote); }
        for (const c of body.cmds as { cmd: Command }[]) {
          try { this.o.onCmd(c.cmd); } catch { /* one bad command never stops the remote */ }
        }
      } catch {
        await sleep(backoff(fails++));
      }
      await sleep(Math.max(0, MIN_GAP_MS - (Date.now() - t0)));
    }
  }
}

export interface ClientView { state: HostState | null; host: boolean }

export class RemoteClient {
  private run = 0;
  private v = 0;
  code = '';

  constructor(private o: Common & {
    onView: (view: ClientView) => void;
    onError: (msg: string, fatal: boolean) => void;
  }) {}

  join(code: string) {
    this.leave();
    this.code = code;
    this.v = 0;
    void this.loop(++this.run);
  }

  leave() { this.run++; this.code = ''; }

  // `quiet`: a background message (the listening phone checking in); failures aren't shown.
  async send(cmd: Command, quiet = false): Promise<boolean> {
    if (!this.code) return false;
    try {
      const r = await this.o.fetch('/api/remote', {
        method: 'POST',
        headers: { 'x-passcode': this.o.passcode(), 'content-type': 'application/json' },
        body: JSON.stringify({ code: this.code, cmd }),
      });
      if (r.ok) return true;
      const body = await r.json().catch(() => ({}));
      if (!quiet || r.status === 401) this.o.onError(body.error || `Failed (${r.status})`, r.status === 401);
    } catch {
      if (!quiet) this.o.onError('No connection. Try again.', false);
    }
    return false;
  }

  private async loop(run: number) {
    let fails = 0;
    while (run === this.run) {
      const t0 = Date.now();
      try {
        const r = await this.o.fetch(`/api/remote?role=remote&code=${this.code}&v=${this.v}`, { headers: { 'x-passcode': this.o.passcode() } });
        const body = await r.json().catch(() => ({}));
        if (run !== this.run) return;
        if (!r.ok) {
          const fatal = refused(r.status, body, [401, 400, 503, 500]);
          this.o.onError(body.error || `Remote failed (${r.status})`, fatal);
          if (fatal) { this.leave(); return; }
          throw new Error(body.error);
        }
        fails = 0;
        this.v = body.version;
        this.o.onView({ state: body.state, host: !!body.host });
      } catch {
        if (run !== this.run) return;
        if (fails === 2) this.o.onView({ state: null, host: false });
        await sleep(backoff(fails++));
      }
      await sleep(Math.max(0, MIN_GAP_MS - (Date.now() - t0)));
    }
  }
}
