// Turns the two translation sessions' events into caption entries.
//
// Lane "hi" translates into Hindi, so it only produces output when you (English) speak.
// Lane "en" translates into English, so it only produces output when the class (Hindi) speaks.
// Both lanes hear the same mic and both send input transcripts; whichever lane produces a
// translation for a line owns it, and the other lane's copy of those words is cleared.
// Live Translate rarely sends turn ends, so the translator ends a line after a pause, and a
// long translation is cut at a sentence end so captions don't grow into a wall of text.

import type { Lane } from '../server/liveConfig';

export type { Lane };
export type Who = 't' | 's'; // teacher (you) or students (class)

export interface Entry {
  id: number;
  who: Who;
  src: string; // what was said
  tr: string; // the translation
  live: boolean; // still being spoken / translated
  typed?: boolean; // typed into the "type to say it" box, not heard by the mic
}

export type TranscriptEvent =
  | { type: 'input'; lane: Lane; text: string }
  | { type: 'output'; lane: Lane; text: string }
  | { type: 'turn'; lane: Lane }
  | { type: 'typed'; src: string; tr: string } // typed English and its Hindi, added as your line
  | { type: 'clear' };

interface LaneState {
  input: string;
  output: string;
}

export interface TranscriptState {
  entries: Entry[];
  lanes: Record<Lane, LaneState>;
  nextId: number;
}

const MAX_ENTRIES = 30;
export const SPLIT_CHARS = 160;

const LANES: Lane[] = ['hi', 'en'];
const emptyLane = (): LaneState => ({ input: '', output: '' });

export function initialState(): TranscriptState {
  return { entries: [], lanes: { hi: emptyLane(), en: emptyLane() }, nextId: 1 };
}

const other = (l: Lane): Lane => (l === 'hi' ? 'en' : 'hi');
const whoForLane = (l: Lane): Who => (l === 'hi' ? 't' : 's');

// Transcripts arrive as pieces that carry their own spacing, so they are joined as-is.
function appendPiece(acc: string, piece: string): string {
  return acc ? acc + piece : piece.trimStart();
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

// Which language the words are in, judged by script: mostly Devanagari letters means Hindi.
// Any other script counts as "not Hindi": the recognizer sometimes hears short English replies as
// Japanese or another language, and those must not become a "Class" line.
function scriptLang(s: string): Lane | null {
  const hi = (s.match(/[\u0900-\u097F]/g) || []).length;
  const otherLetters = (s.match(/\p{L}/gu) || []).length - hi;
  if (!hi && !otherLetters) return null;
  return hi >= otherLetters ? 'hi' : 'en';
}

// Despite echoTargetLanguage: false, a lane sometimes repeats words already in its target
// language (Hindi heard by the into-Hindi lane comes back as Hindi). That is not a translation,
// so it must not claim the line; the other lane's real translation should.
function isEcho(l: Lane, lanes: Record<Lane, LaneState>): boolean {
  return scriptLang(lanes[l].input || lanes[other(l)].input) === l;
}

export function reduce(state: TranscriptState, ev: TranscriptEvent): TranscriptState {
  if (ev.type === 'clear') return initialState();
  if (ev.type === 'typed') {
    // Goes after the finished lines; whatever the mic is hearing right now stays live below it.
    const entry: Entry = { id: state.nextId, who: 't', src: tidy(ev.src), tr: tidy(ev.tr), live: false, typed: true };
    return { ...state, entries: [...state.entries, entry].slice(-MAX_ENTRIES), nextId: state.nextId + 1 };
  }
  const lanes = { hi: { ...state.lanes.hi }, en: { ...state.lanes.en } };
  const lane = lanes[ev.lane];
  let { entries, nextId } = state;

  const finish = (l: Lane) => {
    const src = tidy(lanes[l].input) || tidy(lanes[other(l)].input);
    entries = [...entries, { id: nextId++, who: whoForLane(l), src, tr: tidy(lanes[l].output), live: false }].slice(-MAX_ENTRIES);
    lanes[l] = emptyLane();
    // The other lane heard the same words; they belong to this line now.
    lanes[other(l)] = { ...lanes[other(l)], input: '' };
  };

  if (ev.type === 'input') {
    lane.input = appendPiece(lane.input, ev.text);
  } else if (ev.type === 'output') {
    lane.output = appendPiece(lane.output, ev.text);
    if (lane.output.length >= SPLIT_CHARS && /[.?!।]\s*$/.test(lane.output)) {
      if (isEcho(ev.lane, lanes)) lanes[ev.lane] = emptyLane();
      else finish(ev.lane);
    }
  } else if (ev.type === 'turn') {
    if (tidy(lane.output) && !isEcho(ev.lane, lanes)) finish(ev.lane);
    else lanes[ev.lane] = emptyLane();
  }
  return { entries, lanes, nextId };
}

// The line being spoken right now, if any, for the panel to show under the finished ones.
export function liveEntry(state: TranscriptState): Entry | null {
  const withOutput = LANES.find((l) => tidy(state.lanes[l].output) && !isEcho(l, state.lanes));
  if (withOutput) {
    const l = state.lanes[withOutput];
    const src = tidy(l.input) || tidy(state.lanes[other(withOutput)].input);
    return { id: -1, who: whoForLane(withOutput), src, tr: tidy(l.output), live: true };
  }
  const longest = LANES
    .map((l) => tidy(state.lanes[l].input))
    .sort((a, b) => b.length - a.length)[0];
  if (!longest) return null;
  return { id: -1, who: /[\u0900-\u097F]/.test(longest) ? 's' : 't', src: longest, tr: '', live: true };
}

export function visibleEntries(state: TranscriptState): Entry[] {
  const live = liveEntry(state);
  return live ? [...state.entries, live] : state.entries;
}
