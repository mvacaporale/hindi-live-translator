// What the laptop and phone of the phone remote share with the server (server/remote.ts).
// Kept apart from it so the browser bundle doesn't pull in the database driver.

export type Command =
  | { do: 'next' } | { do: 'prev' }
  | { do: 'listen'; on: boolean }
  | { do: 'voice'; on: boolean }
  | { do: 'type'; text: string };

// What the laptop shows the phone. Kept small; the phone only needs to know what a tap will do.
export interface HostState {
  status: string; // the translator status (idle, listening, paused, ...)
  speak: boolean;
  present: boolean;
  line?: { who: string; src: string; tr: string } | null; // the newest caption
}

export const isCode = (c: unknown): c is string => typeof c === 'string' && /^\d{4}$/.test(c);
export const newCode = (rand = Math.random) => String(1000 + Math.floor(rand() * 9000));
