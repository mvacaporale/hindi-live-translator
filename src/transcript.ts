// Turns the two translation sessions' events into caption entries.
//
// Lane "hi" translates into Hindi, so it only produces output when you (English) speak.
// Lane "en" translates into English, so it only produces output when the class (Hindi) speaks.
// Both lanes hear the same mic and both send input transcripts; whichever lane produces a
// translation for a turn owns it, and the other lane's copy of that turn is dropped.

export type Lane = 'hi' | 'en';
export type Who = 't' | 's'; // teacher (you) or students (class)

export interface Entry {
  id: number;
  who: Who;
  src: string; // what was said
  tr: string; // the translation
  live: boolean; // still being spoken / translated
}

export type TranscriptEvent =
  | { type: 'input'; lane: Lane; text: string }
  | { type: 'output'; lane: Lane; text: string }
  | { type: 'turn'; lane: Lane }
  | { type: 'clear' };

interface LaneState {
  input: string;
  output: string;
  muted: boolean; // the other lane already claimed this turn
}

export interface TranscriptState {
  entries: Entry[];
  lanes: Record<Lane, LaneState>;
  nextId: number;
}

export const MAX_ENTRIES = 30;

const emptyLane = (): LaneState => ({ input: '', output: '', muted: false });

export function initialState(): TranscriptState {
  return { entries: [], lanes: { hi: emptyLane(), en: emptyLane() }, nextId: 1 };
}

const other = (l: Lane): Lane => (l === 'hi' ? 'en' : 'hi');
export const whoForLane = (l: Lane): Who => (l === 'hi' ? 't' : 's');

const DEVANAGARI = /[ऀ-ॿ]/;
export const isHindiScript = (s: string) => DEVANAGARI.test(s);

// Transcripts arrive as pieces that carry their own spacing, so they are joined as-is.
export function appendPiece(acc: string, piece: string): string {
  return acc ? acc + piece : piece.trimStart();
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

export function reduce(state: TranscriptState, ev: TranscriptEvent): TranscriptState {
  if (ev.type === 'clear') return initialState();
  const lanes = { hi: { ...state.lanes.hi }, en: { ...state.lanes.en } };
  const lane = lanes[ev.lane];
  let { entries, nextId } = state;

  if (ev.type === 'input') {
    if (!lane.muted) lane.input = appendPiece(lane.input, ev.text);
  } else if (ev.type === 'output') {
    if (!lane.muted) lane.output = appendPiece(lane.output, ev.text);
  } else if (ev.type === 'turn') {
    if (lane.muted) {
      lanes[ev.lane] = emptyLane();
    } else if (tidy(lane.output)) {
      const src = tidy(lane.input) || tidy(lanes[other(ev.lane)].input);
      entries = [...entries, { id: nextId++, who: whoForLane(ev.lane), src, tr: tidy(lane.output), live: false }].slice(-MAX_ENTRIES);
      lanes[ev.lane] = emptyLane();
      // The other lane heard the same words; drop its copy until its own turn ends.
      lanes[other(ev.lane)] = { input: '', output: '', muted: true };
    } else {
      lanes[ev.lane] = emptyLane();
    }
  }
  return { entries, lanes, nextId };
}

// The line being spoken right now, if any, for the panel to show under the finished ones.
export function liveEntry(state: TranscriptState): Entry | null {
  const cands = (['hi', 'en'] as Lane[]).filter((l) => !state.lanes[l].muted);
  const withOutput = cands.find((l) => tidy(state.lanes[l].output));
  if (withOutput) {
    const l = state.lanes[withOutput];
    const src = tidy(l.input) || tidy(state.lanes[other(withOutput)].input);
    return { id: -1, who: whoForLane(withOutput), src, tr: tidy(l.output), live: true };
  }
  const longest = cands
    .map((l) => tidy(state.lanes[l].input))
    .sort((a, b) => b.length - a.length)[0];
  if (!longest) return null;
  return { id: -1, who: isHindiScript(longest) ? 's' : 't', src: longest, tr: '', live: true };
}

export function visibleEntries(state: TranscriptState): Entry[] {
  const live = liveEntry(state);
  return live ? [...state.entries, live] : state.entries;
}
