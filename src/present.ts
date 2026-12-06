// Presentation mode: an HTML slide deck shown next to the captions in an iframe.
// Bundled decks live in public/decks/ (add the file there and a line here); any other
// self-contained .html deck can be opened from Settings and is kept in this browser.

export interface Deck { id: string; title: string; url: string }
export const DECKS: Deck[] = [
  { id: 'my-life-in-america', title: 'My Life in America', url: '/decks/my-life-in-america.html' },
  { id: 'ai-padhai', title: 'AI से पढ़ाई कैसे करें? (AI se padhai)', url: '/decks/ai-se-padhai.html' },
];

export interface DeckFile { name: string; html: string }

// What the iframe should load: a bundled deck by URL, or the user's own file inline.
export function deckSource(id: string, file: DeckFile | null): { src: string } | { srcdoc: string } {
  if (id === 'file' && file) return { srcdoc: file.html };
  return { src: (DECKS.find((d) => d.id === id) ?? DECKS[0]).url };
}

// Keys that turn slides. Pressed while the captions (not the deck) have focus, they are passed
// on to the deck, so the clicker or arrow keys keep working whichever side was last clicked.
const SLIDE_KEYS = new Set(['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
export const isSlideKey = (key: string) => SLIDE_KEYS.has(key);

// Decks are designed for a laptop-sized screen; in a small box (a phone in landscape) their big
// fonts overflow and the top of a slide is cut off. So the deck is laid out at least this big and
// scaled down to fit the box. Returns the factor to enlarge the iframe by (1 = no scaling).
const DECK_MIN_W = 960, DECK_MIN_H = 600;
export function deckScale(w: number, h: number): number {
  if (w <= 0 || h <= 0) return 1;
  return Math.max(1, DECK_MIN_W / w, DECK_MIN_H / h);
}

// The captions' share of the screen beside (width) or below (height) the slides, set by dragging
// the divider. Both sides keep a usable minimum, so a slip of the finger can't hide either one.
export const SPLIT_MIN_PX = 250, SPLIT_MIN_DECK = 0.25;
export function clampSplit(captionsPx: number, totalPx: number): number {
  if (totalPx <= 0) return 1 / 3;
  const lo = Math.min(SPLIT_MIN_PX / totalPx, 0.5), hi = 1 - SPLIT_MIN_DECK;
  return Math.min(hi, Math.max(lo, captionsPx / totalPx));
}
