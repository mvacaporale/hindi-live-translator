import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DECKS, deckSource, isSlideKey } from '../src/present';

describe('presentation decks', () => {
  it('every bundled deck has its file in public/', () => {
    for (const d of DECKS) expect(existsSync(`public${d.url}`), d.url).toBe(true);
  });
  it('loads a bundled deck by URL and falls back to the first one', () => {
    expect(deckSource('ai-padhai', null)).toEqual({ src: DECKS[0].url });
    expect(deckSource('gone', null)).toEqual({ src: DECKS[0].url });
    expect(deckSource('file', null)).toEqual({ src: DECKS[0].url });
  });
  it("loads the user's own file inline", () => {
    expect(deckSource('file', { name: 'x.html', html: '<h1>Hi</h1>' })).toEqual({ srcdoc: '<h1>Hi</h1>' });
  });
  it('passes slide keys on but not letters', () => {
    expect(isSlideKey('ArrowRight')).toBe(true);
    expect(isSlideKey('PageDown')).toBe(true);
    expect(isSlideKey('p')).toBe(false);
  });
});
