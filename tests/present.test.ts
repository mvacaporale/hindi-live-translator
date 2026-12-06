import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DECKS, SPLIT_MIN_DECK, SPLIT_MIN_PX, clampSplit, deckScale, deckSource, isSlideKey } from '../src/present';

describe('presentation decks', () => {
  it('every bundled deck has its file in public/', () => {
    for (const d of DECKS) expect(existsSync(`public${d.url}`), d.url).toBe(true);
  });
  it('loads a bundled deck by URL and falls back to the first one', () => {
    expect(deckSource('ai-padhai', null)).toEqual({ src: '/decks/ai-se-padhai.html' });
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

describe('deckScale', () => {
  it('leaves a laptop-sized box alone', () => expect(deckScale(1280, 720)).toBe(1));
  it('enlarges a phone-landscape box so the slide fits', () => expect(deckScale(560, 390)).toBeCloseTo(960 / 560));
  it('copes with a hidden box', () => expect(deckScale(0, 0)).toBe(1));
});

describe('caption divider', () => {
  it('keeps the dragged share', () => expect(clampSplit(400, 1000)).toBeCloseTo(0.4));
  it('never makes the captions smaller than the minimum', () => expect(clampSplit(50, 1000)).toBeCloseTo(SPLIT_MIN_PX / 1000));
  it('always leaves a quarter for the slides', () => expect(clampSplit(990, 1000)).toBeCloseTo(1 - SPLIT_MIN_DECK));
  it('caps the minimum at half on a tiny screen', () => expect(clampSplit(10, 300)).toBeCloseTo(0.5));
});
