// What the laptop and phone of the phone remote share with the server (server/remote.ts).
// Kept apart from it so the browser bundle doesn't pull in the database driver.

export type Command =
  | { do: 'next' } | { do: 'prev' }
  | { do: 'listen'; on: boolean }
  | { do: 'voice'; on: boolean }
  | { do: 'type'; text: string }
  // From a phone that speaks one side of the translation aloud ("listening phone"): which side it
  // says (null: it stopped), sent on join and every LISTENER_BEAT_MS; and when it starts and stops
  // speaking, so the laptop can keep its mic shut while the phone's voice is in the room.
  | { do: 'listener'; lane: Hear | null }
  | { do: 'speaking'; on: boolean }
  // From a phone that recorded a clip (tap to record, tap to send): while it records, so the laptop
  // doesn't also caption the same words from the room, then the clip's translation (server/clip.ts).
  | { do: 'recording'; on: boolean }
  | { do: 'clip'; who: 't' | 's'; src: string; tr: string };

// Which translations a device says aloud: 'hi' = the Hindi ones (English was spoken), 'en' = the
// English ones (Hindi was spoken).
export type Hear = 'hi' | 'en';
export const isHear = (h: unknown): h is Hear => h === 'hi' || h === 'en';

// A finished caption, as the listening phone needs it. `id` counts up within one laptop page
// (`sid`), so the phone can tell which lines it has already said.
export interface SharedLine { id: number; who: string; src: string; tr: string; typed?: boolean }

// What the laptop shows the phone. Kept small; the phone only needs to know what a tap will do.
export interface HostState {
  status: string; // the translator status (idle, listening, paused, ...)
  speak: boolean;
  present: boolean;
  line?: { who: string; src: string; tr: string } | null; // the newest caption
  sid?: string; // changes when the laptop's page reloads (line ids start again)
  lines?: SharedLine[]; // the last few finished captions, oldest first
  ahead?: { who: string; tr: string } | null; // the line in progress has paused: fetch its speech now
}

export const LISTENER_BEAT_MS = 15_000;
// A phone's recorded clip is sent on its own after this long (server/clip.ts checks the size).
export const MAX_CLIP_SECONDS = 60;

export const isCode = (c: unknown): c is string => typeof c === 'string' && /^\d{4}$/.test(c);
export const newCode = (rand = Math.random) => String(1000 + Math.floor(rand() * 9000));
