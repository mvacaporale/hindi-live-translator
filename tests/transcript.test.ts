import { describe, expect, it } from 'vitest';
import { initialState, liveEntry, reduce, type TranscriptEvent } from '../src/transcript';

const run = (evs: TranscriptEvent[]) => evs.reduce(reduce, initialState());

describe('transcript', () => {
  it('turns an English utterance into a teacher entry translated to Hindi', () => {
    const s = run([
      { type: 'input', lane: 'hi', text: 'Good ' },
      { type: 'input', lane: 'en', text: 'Good ' },
      { type: 'input', lane: 'hi', text: 'morning' },
      { type: 'input', lane: 'en', text: 'morning' },
      { type: 'output', lane: 'hi', text: 'सुप्रभात' },
      { type: 'turn', lane: 'hi' },
      { type: 'turn', lane: 'en' },
    ]);
    expect(s.entries).toEqual([{ id: 1, who: 't', src: 'Good morning', tr: 'सुप्रभात', live: false }]);
    expect(liveEntry(s)).toBeNull();
  });

  it('turns a Hindi utterance into a class entry translated to English', () => {
    const s = run([
      { type: 'input', lane: 'en', text: 'सबसे बड़ा ग्रह?' },
      { type: 'output', lane: 'en', text: 'The biggest planet?' },
      { type: 'turn', lane: 'en' },
    ]);
    expect(s.entries[0]).toMatchObject({ who: 's', src: 'सबसे बड़ा ग्रह?', tr: 'The biggest planet?' });
  });

  it('clears the other lane\'s copy of a finished line, then follows the next speaker at once', () => {
    let s = run([
      { type: 'input', lane: 'hi', text: 'Hello' },
      { type: 'input', lane: 'en', text: 'Hello' },
      { type: 'output', lane: 'hi', text: 'नमस्ते' },
      { type: 'turn', lane: 'hi' },
    ]);
    expect(liveEntry(s)).toBeNull();
    s = reduce(s, { type: 'input', lane: 'en', text: 'क्या' }); // a kid answers straight away
    expect(liveEntry(s)).toMatchObject({ who: 's', src: 'क्या', live: true });
  });

  it('cuts a long translation at a sentence end', () => {
    const long = 'This is a long sentence that keeps going. '.repeat(4).trim();
    const s = run([
      { type: 'input', lane: 'en', text: 'बहुत लंबा' },
      { type: 'output', lane: 'en', text: long },
      { type: 'output', lane: 'en', text: ' Next' },
    ]);
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0]).toMatchObject({ who: 's', tr: long });
    expect(liveEntry(s)).toMatchObject({ who: 's', tr: 'Next' });
  });

  it('ignores the into-Hindi lane echoing Hindi and lets the English translation claim the line', () => {
    let s = run([
      { type: 'input', lane: 'hi', text: 'हाँ अच्छा है?' },
      { type: 'input', lane: 'en', text: 'हाँ अच्छा है?' },
      { type: 'output', lane: 'hi', text: 'हाँ अच्छा है?' }, // echo
    ]);
    expect(liveEntry(s)).toMatchObject({ who: 's', tr: '' }); // the echo is not shown as a translation
    s = reduce(s, { type: 'turn', lane: 'hi' });
    expect(s.entries).toEqual([]);
    s = reduce(s, { type: 'output', lane: 'en', text: 'Yes, is it good?' });
    s = reduce(s, { type: 'turn', lane: 'en' });
    expect(s.entries).toEqual([{ id: 1, who: 's', src: 'हाँ अच्छा है?', tr: 'Yes, is it good?', live: false }]);
  });

  it('does not make a class line from English heard as Japanese', () => {
    const s = run([
      { type: 'input', lane: 'en', text: '本当そう。' },
      { type: 'output', lane: 'en', text: "That's true." },
      { type: 'turn', lane: 'en' },
    ]);
    expect(s.entries).toEqual([]);
  });

  it('ignores the into-English lane echoing English', () => {
    const s = run([
      { type: 'input', lane: 'en', text: 'Hello class' },
      { type: 'output', lane: 'en', text: 'Hello class' },
      { type: 'turn', lane: 'en' },
      { type: 'input', lane: 'hi', text: 'Hello class' },
      { type: 'output', lane: 'hi', text: 'नमस्ते कक्षा' },
      { type: 'turn', lane: 'hi' },
    ]);
    expect(s.entries).toEqual([{ id: 1, who: 't', src: 'Hello class', tr: 'नमस्ते कक्षा', live: false }]);
  });

  it('shows the live line with its partial translation', () => {
    const s = run([
      { type: 'input', lane: 'hi', text: 'Jupiter is' },
      { type: 'input', lane: 'en', text: 'Jupiter is big' },
      { type: 'output', lane: 'hi', text: 'बृहस्पति' },
    ]);
    expect(liveEntry(s)).toMatchObject({ who: 't', src: 'Jupiter is', tr: 'बृहस्पति' });
  });

  it('guesses the speaker from the script before any translation arrives', () => {
    expect(liveEntry(run([{ type: 'input', lane: 'hi', text: 'नमस्ते' }]))?.who).toBe('s');
    expect(liveEntry(run([{ type: 'input', lane: 'hi', text: 'Hi' }]))?.who).toBe('t');
  });

  it('ignores a turn with no translation', () => {
    const s = run([{ type: 'input', lane: 'hi', text: 'umm' }, { type: 'turn', lane: 'hi' }]);
    expect(s.entries).toEqual([]);
  });
});

describe('demo script through the transcript', () => {
  it('produces one entry per line with the right speaker', async () => {
    const { demoTicks } = await import('../src/demo');
    const s = demoTicks().flat().reduce(reduce, initialState());
    expect(s.entries.map((e) => e.who)).toEqual(['t', 's', 't', 's', 't', 's', 't']);
    expect(s.entries[1]).toMatchObject({ src: 'सबसे बड़ा ग्रह कौन सा है?', tr: 'Which planet is the biggest?' });
    expect(liveEntry(s)).toBeNull();
  });
});

describe('typed lines', () => {
  it('adds a finished "You" line that does not disturb what the mic is hearing', async () => {
    const { initialState, reduce, visibleEntries } = await import('../src/transcript');
    let s = initialState();
    s = reduce(s, { type: 'input', lane: 'hi', text: 'Good morning' });
    s = reduce(s, { type: 'typed', src: ' Open your books ', tr: 'अपनी किताबें खोलो' });
    expect(s.entries).toEqual([{ id: 1, who: 't', src: 'Open your books', tr: 'अपनी किताबें खोलो', live: false, typed: true }]);
    expect(s.lanes.hi.input).toBe('Good morning');
    expect(visibleEntries(s).map((e) => e.live)).toEqual([false, true]);
    s = reduce(s, { type: 'output', lane: 'hi', text: 'सुप्रभात' });
    s = reduce(s, { type: 'turn', lane: 'hi' });
    expect(s.entries[1]).toMatchObject({ id: 2, src: 'Good morning', tr: 'सुप्रभात' });
  });
});
