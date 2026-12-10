// Usage log event types and the per-session summary. No database code, so the browser can use it too.
export interface UsageEvent {
  sid: string; // one id per listening session (Start listening → page closed or stopped)
  t: string; // ISO time on the device
  kind: string;
  data?: Record<string, unknown>;
}

export interface StoredEvent extends UsageEvent { data: Record<string, unknown> }

export interface SessionSummary {
  sid: string;
  start: string;
  end: string;
  minutes: number;
  lines: { you: number; class: number };
  medianFirstWordsMs: number | null; // speech heard → first translated words on screen
  reconnects: number;
  stalls: number; // lanes restarted for going quiet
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
      stalls: es.filter((e) => e.kind === 'stall').length,
      errors: es.filter((e) => e.kind === 'error' || (e.kind === 'status' && e.data.status === 'error'))
        .map((e) => String(e.data.message ?? e.data.detail ?? '')),
      flagged: es.filter((e) => e.kind === 'flag').length,
    };
  });
}
