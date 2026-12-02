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

  it('drops the other lane while it is still finishing the same turn', () => {
    let s = run([
      { type: 'input', lane: 'hi', text: 'Hello' },
      { type: 'output', lane: 'hi', text: 'नमस्ते' },
      { type: 'turn', lane: 'hi' },
      { type: 'input', lane: 'en', text: 'Hello' }, // late copy from the other lane
    ]);
    expect(liveEntry(s)).toBeNull();
    s = reduce(s, { type: 'turn', lane: 'en' });
    s = reduce(s, { type: 'input', lane: 'en', text: 'क्या' });
    expect(liveEntry(s)).toMatchObject({ who: 's', src: 'क्या', live: true });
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
