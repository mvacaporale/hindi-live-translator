import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HANDOVER_MS, ListenerFeed, ListenerLink, SPEAK_CAP_MS, lineLang } from '../src/listener';
import { LISTENER_BEAT_MS, type HostState } from '../server/remoteCode';

const st = (sid: string, lines: [number, string, string][], ahead?: { who: string; tr: string }): HostState => ({
  status: 'listening', speak: false, present: false, sid,
  lines: lines.map(([id, who, tr]) => ({ id, who, src: '', tr })), ahead: ahead ?? null,
});

describe('ListenerFeed (the listening phone)', () => {
  it('says only new lines of its side, never the backlog', () => {
    const f = new ListenerFeed('hi');
    expect(f.take(st('a', [[1, 't', 'नमस्ते'], [2, 's', 'Hello']]))).toEqual([]); // backlog
    expect(f.take(st('a', [[1, 't', 'नमस्ते'], [2, 's', 'Hello'], [3, 't', 'बैठो'], [4, 's', 'Yes'], [5, 't', 'अच्छा']]))).toEqual(['बैठो', 'अच्छा']);
    expect(f.take(st('a', [[4, 's', 'Yes'], [5, 't', 'अच्छा']]))).toEqual([]); // same again
    f.lane = 'en';
    expect(f.take(st('a', [[5, 't', 'अच्छा'], [6, 's', 'Okay'], [7, 't', 'हाँ']]))).toEqual(['Okay']);
  });

  it('a new chat or a reload on the laptop (new sid) starts the ids again without losing its first line', () => {
    const f = new ListenerFeed('hi');
    f.take(st('a', [[8, 't', 'पुरानी']]));
    expect(f.take(st('b', [[1, 't', 'नई']]))).toEqual(['नई']);
  });

  it('keeps count while saying nothing, so switching on later skips what was missed', () => {
    const f = new ListenerFeed(null);
    f.take(st('a', []));
    expect(f.take(st('a', [[1, 't', 'एक']]))).toEqual([]);
    f.lane = 'hi';
    expect(f.take(st('a', [[1, 't', 'एक'], [2, 't', 'दो']]))).toEqual(['दो']);
  });

  it('prefetches only a paused line of its side', () => {
    const f = new ListenerFeed('hi');
    expect(f.ahead(st('a', [], { who: 't', tr: 'रुको' }))).toBe('रुको');
    expect(f.ahead(st('a', [], { who: 's', tr: 'Wait' }))).toBe('');
    expect(lineLang('s')).toBe('en');
  });
});

describe('ListenerLink (the laptop)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const make = (hold = true) => {
    const held: boolean[] = [], lanes: (string | null)[] = [];
    const link = new ListenerLink({ onHold: (on) => held.push(on), onChange: (l) => lanes.push(l), holdMic: () => hold });
    return { link, held, lanes };
  };

  it('knows the phone’s side until it stops checking in', () => {
    const { link, lanes } = make();
    link.heard('hi');
    expect(link.lane).toBe('hi');
    vi.advanceTimersByTime(LISTENER_BEAT_MS * 3 + 10);
    link.check();
    expect(link.lane).toBeNull();
    expect(lanes).toEqual(['hi', null]);
  });

  it('shuts the mic when a line is handed over, until the phone has said it', () => {
    const { link, held } = make();
    link.heard('hi');
    link.handOver();
    expect(held).toEqual([true]);
    link.speaking(true);
    vi.advanceTimersByTime(HANDOVER_MS + 100); // still speaking: stays shut
    expect(held).toEqual([true]);
    link.speaking(false);
    expect(held).toEqual([true, false]);
  });

  it('opens the mic again if the phone never starts, or never says it stopped', () => {
    const { link, held } = make();
    link.heard('hi');
    link.handOver();
    vi.advanceTimersByTime(HANDOVER_MS);
    expect(held).toEqual([true, false]);
    link.speaking(true);
    vi.advanceTimersByTime(SPEAK_CAP_MS);
    expect(held).toEqual([true, false, true, false]);
  });

  it('a line handed over while speaking keeps the mic shut past the first one’s end', () => {
    const { link, held } = make();
    link.heard('hi');
    link.handOver();
    link.speaking(true);
    link.handOver();
    link.speaking(false);
    expect(held).toEqual([true]);
    vi.advanceTimersByTime(HANDOVER_MS);
    expect(held).toEqual([true, false]);
  });

  it('leaves the mic alone when the setting is off or no phone is there', () => {
    const off = make(false);
    off.link.heard('hi');
    off.link.handOver();
    off.link.speaking(true);
    expect(off.held).toEqual([]);
    const none = make();
    none.link.handOver();
    expect(none.held).toEqual([]);
  });
});
