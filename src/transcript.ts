// Turns the two translation sessions' events into caption entries.
//
// Lane "hi" translates into Hindi, so it only produces output when you (English) speak.
// Lane "en" translates into English, so it only produces output when the class (Hindi) speaks.
// Both lanes hear the same mic and both send input transcripts; whichever lane produces a
// translation for a line owns it, and the other lane's copy of those words is cleared.
// Live Translate rarely sends turn ends, so the translator ends a line after a pause, and a
// long translation is cut at a sentence end so captions don't grow into a wall of text.

import type { Lane } from '../server/liveConfig';
import { romanize } from './romanize';

export type { Lane };
export type Who = 't' | 's'; // an English line (shown in Hindi) or a Hindi line (shown in English); the panel labels lines by language, not by who spoke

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
  input: string; // words heard for the line in progress (cleared when the other lane claims them)
  output: string;
  heard: string; // everything this lane heard since its own last line end; never cleared by the other lane
  peer: string; // what the other lane heard over that same stretch
  claimed: boolean; // the other lane finished a line from these words
}

export interface TranscriptState {
  entries: Entry[];
  lanes: Record<Lane, LaneState>;
  nextId: number;
}

const MAX_ENTRIES = 30;
// Long enough that one person's turn usually stays one line (shorter cut people off mid-thought).
export const SPLIT_CHARS = 280;

const LANES: Lane[] = ['hi', 'en'];
const emptyLane = (): LaneState => ({ input: '', output: '', heard: '', peer: '', claimed: false });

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

// How much of the text is Devanagari, 0..1.
function hindiShare(s: string): number {
  const letters = (s.match(/\p{L}/gu) || []).length;
  return letters ? (s.match(/[\u0900-\u097F]/g) || []).length / letters : 0;
}

// English is written in Latin letters; text with no letters at all counts as fine.
function mostlyLatin(s: string): boolean {
  const letters = (s.match(/\p{L}/gu) || []).length;
  return (s.match(/\p{Script=Latin}/gu) || []).length >= letters / 2;
}

const words = (s: string) => s.toLowerCase().match(/\p{L}+/gu) || [];

// Whether a romanized Hindi output just spells out what was heard: most of its words (matched on
// their first three letters, since spellings vary) are in the heard text.
function sameWords(roman: string, heard: string): boolean {
  const out = words(roman);
  if (out.length < 3) return false;
  const seen = new Set(words(heard).map((w) => w.slice(0, 3)));
  return out.filter((w) => seen.has(w.slice(0, 3))).length / out.length >= 0.6;
}

// Common Hindi words that aren't English words; two or more mean Latin-letter text is romanized Hindi.
const HINDI_WORDS = new Set(['hai', 'hain', 'kya', 'nahi', 'nahin', 'naheen', 'toh', 'mein', 'main', 'aap', 'hum', 'ham', 'yeh', 'ye', 'woh', 'wo', 'kar', 'karo', 'karna', 'tha', 'thi', 'bhi', 'ka', 'ki', 'ke', 'ko', 'se', 'ho', 'accha', 'acha', 'theek', 'thik', 'bahut', 'kaise', 'kyun', 'kyon', 'matlab', 'wala', 'wali', 'aur', 'lekin', 'samajh', 'batao', 'dekho', 'haan', 'ji']);
function romanHindi(s: string): boolean {
  return mostlyLatin(s) && words(s).filter((w) => HINDI_WORDS.has(w)).length >= 2;
}

// Despite echoTargetLanguage: false, a lane sometimes "translates" words already in its target
// language. That is not a translation, so it must not claim the line; the other lane's should.
// Judged by what this lane itself heard since its last line end (`heard`), which the other lane
// never clears: a late answer after the other lane already took the words is still an echo
// (English heard as Russian and translated back into English), not a second line with no source.
//
// The into-Hindi lane also mishears the class: kids' Hindi comes back as Spanish with some Hindi
// mixed in, and gets "translated" into Hindi as if you had said it. So it is an echo too when a
// fair part of what it heard was Hindi, or when the other lane heard Hindi over the same stretch
// and is translating it (or just did). Hindi can also be heard in Latin letters ("to iski practice
// kar lena"); then its "translation" is the same words in Devanagari, which is an echo too.
function isEcho(l: Lane, lanes: Record<Lane, LaneState>): boolean {
  const me = lanes[l], them = lanes[other(l)];
  const heard = me.heard || me.input || them.input;
  if (l === 'en') {
    // Hindi heard in Latin letters ("aap kya kar rahe ho") is still Hindi, and its English is a
    // real translation, not an echo of the words heard.
    if (romanHindi(heard) && !sameWords(tidy(me.output), heard)) return false;
    return scriptLang(heard) === 'en';
  }
  if (scriptLang(heard) === l) return true;
  // A "You" line needs English, which is written in Latin letters. Class Hindi heard as Japanese
  // (or Russian, Arabic...) and "translated" into Hindi is not you speaking.
  if (!mostlyLatin(me.heard || me.input || them.input)) return true;
  if (hindiShare(me.heard) >= 0.2) return true;
  if (sameWords(romanize(tidy(me.output)), me.heard || me.input)) return true;
  return scriptLang(me.peer) === 'hi' && (!!tidy(them.output) || me.claimed);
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
    lanes[other(l)] = { ...lanes[other(l)], input: '', claimed: true };
  };

  if (ev.type === 'input') {
    lane.input = appendPiece(lane.input, ev.text);
    lane.heard = appendPiece(lane.heard, ev.text);
    const o = lanes[other(ev.lane)];
    o.peer = appendPiece(o.peer, ev.text);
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
  return { id: -1, who: /[\u0900-\u097F]/.test(longest) || !mostlyLatin(longest) ? 's' : 't', src: longest, tr: '', live: true };
}

export function visibleEntries(state: TranscriptState): Entry[] {
  const live = liveEntry(state);
  return live ? [...state.entries, live] : state.entries;
}
