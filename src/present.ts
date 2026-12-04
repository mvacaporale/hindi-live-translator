// Presentation mode: an HTML slide deck shown next to the captions in an iframe.
// Bundled decks live in public/decks/ (add the file there and a line here); any other
// self-contained .html deck can be opened from Settings and is kept in this browser.

export interface Deck { id: string; title: string; url: string }
export const DECKS: Deck[] = [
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
