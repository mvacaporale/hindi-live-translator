import { describe, expect, it } from 'vitest';
import { initialState, liveEntry, offTrack, reduce, unloop, type TranscriptEvent } from '../src/transcript';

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

  it('drops a late echo after the other lane already claimed the words (real class log)', () => {
    // You said it in English; the into-English lane heard it as Russian and "translated" it.
    const s = run([
      { type: 'input', lane: 'hi', text: "Let's see if this translation tool works." },
      { type: 'input', lane: 'en', text: 'Давайте посмотрим, работает ли этот переводчик.' },
      { type: 'output', lane: 'hi', text: 'देखते हैं कि यह अनुवाद उपकरण काम करता है या नहीं।' },
      { type: 'turn', lane: 'hi' },
      { type: 'output', lane: 'en', text: "Let's see if this translator works." },
      { type: 'turn', lane: 'en' },
    ]);
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0]).toMatchObject({ who: 't' });
  });

  it('still makes a class line when the late lane heard Hindi', () => {
    const s = run([
      { type: 'input', lane: 'hi', text: 'सही जवाब' },
      { type: 'input', lane: 'en', text: 'सही जवाब' },
      { type: 'output', lane: 'en', text: 'Right answer' },
      { type: 'turn', lane: 'en' },
    ]);
    expect(s.entries).toEqual([expect.objectContaining({ who: 's', src: 'सही जवाब', tr: 'Right answer' })]);
  });

  it('does not make Hindi speech an English line when the into-Hindi lane hears it in Latin letters first', () => {
    // The into-English lane heard Hindi but its translation is still on the way.
    const s = run([
      { type: 'input', lane: 'en', text: 'तो इसकी प्रैक्टिस कर लेना घर से' },
      { type: 'input', lane: 'hi', text: 'To iski practice kar lena ghar se' },
      { type: 'output', lane: 'hi', text: 'तो इसकी प्रैक्टिस घर से कर लेना' },
      { type: 'turn', lane: 'hi' },
      { type: 'output', lane: 'en', text: 'So practice this at home' },
      { type: 'turn', lane: 'en' },
    ]);
    expect(s.entries).toEqual([expect.objectContaining({ who: 's', tr: 'So practice this at home' })]);
  });

  it('makes a हिंदी → English line when both lanes hear Hindi in Latin letters', () => {
    const s = run([
      { type: 'input', lane: 'en', text: 'Aap kya kar rahe ho, batao' },
      { type: 'input', lane: 'hi', text: 'Aap kya kar rahe ho, batao' },
      { type: 'output', lane: 'hi', text: 'आप क्या कर रहे हो, बताओ' },
      { type: 'output', lane: 'en', text: 'What are you doing, tell me' },
      { type: 'turn', lane: 'hi' },
      { type: 'turn', lane: 'en' },
    ]);
    expect(s.entries).toEqual([expect.objectContaining({ who: 's', tr: 'What are you doing, tell me' })]);
  });

  it('still drops the into-English lane repeating English that happens to use Hindi-looking words', () => {
    const s = run([
      { type: 'input', lane: 'en', text: 'Ji, main point is ke we practice' },
      { type: 'output', lane: 'en', text: 'Yes, main point is that we practice' },
      { type: 'turn', lane: 'en' },
    ]);
    expect(s.entries).toEqual([]);
  });

  it('does not show the class as "You" when the into-Hindi lane mishears Hindi as Spanish (flagged in class)', () => {
    const s = run([
      { type: 'input', lane: 'en', text: 'नाहीतर मी तर अशीच बचपन' },
      { type: 'output', lane: 'en', text: "Otherwise, I'm just like this since childhood" },
      { type: 'input', lane: 'hi', text: 'Entonces, no, pero más puedo. No, no, no, no, no, no, no. ग्रीन का मतलब सही है, ग्रीन का मतलब' },
      { type: 'output', lane: 'hi', text: 'तो, नहीं, लेकिन मैं और नहीं कर सकता।' },
      { type: 'turn', lane: 'hi' },
    ]);
    expect(s.entries).toEqual([]);
    expect(liveEntry(s)).toMatchObject({ who: 's', src: 'नाहीतर मी तर अशीच बचपन' });
  });

  it('makes one class line when a kid\'s words are heard as Hindi by one lane and English by the other', () => {
    const s = run([
      { type: 'input', lane: 'en', text: 'यू आर राइट?' },
      { type: 'input', lane: 'hi', text: 'You are surprised?' },
      { type: 'output', lane: 'en', text: "You're right?" },
      { type: 'output', lane: 'hi', text: 'आप हैरान हैं?' },
      { type: 'turn', lane: 'en' },
      { type: 'turn', lane: 'hi' },
    ]);
    expect(s.entries).toEqual([expect.objectContaining({ who: 's', tr: "You're right?" })]);
  });

  it('keeps your line when the other lane writes your English in Hindi letters but translates nothing', () => {
    const s = run([
      { type: 'input', lane: 'en', text: 'ओके गाइज़' },
      { type: 'input', lane: 'hi', text: 'Okay, guys.' },
      { type: 'output', lane: 'hi', text: 'ठीक है, दोस्तों।' },
      { type: 'turn', lane: 'en' },
      { type: 'turn', lane: 'hi' },
    ]);
    expect(s.entries).toEqual([expect.objectContaining({ who: 't', src: 'Okay, guys.' })]);
  });

  it('does not show the class as "You" when the into-Hindi lane hears Hindi as Japanese (class screenshot)', () => {
    const s = run([
      { type: 'input', lane: 'hi', text: '何で言わなかったの?いや、お前が言ったじゃん。バカ。' },
      { type: 'output', lane: 'hi', text: 'क्यों नहीं बताया तुमने? नहीं, तुमने ही तो कहा था। बेवकूफ।' },
    ]);
    expect(liveEntry(s)?.who).not.toBe('t');
    expect(reduce(s, { type: 'turn', lane: 'hi' }).entries).toEqual([]);
  });

  it('keeps English whose Hindi is mostly the same words in Devanagari ("Hello, testing", usage log)', () => {
    for (const tr of ['हेलो, टेस्टिंग, टेस्टिंग, टेस्टिंग।', 'नमस्ते। नमस्ते, टेस्टिंग, टेस्टिंग, टेस्टिंग।']) {
      const s = run([
        { type: 'input', lane: 'en', text: 'Hello, testing, testing, testing.' },
        { type: 'input', lane: 'hi', text: 'Hello, testing, testing, testing.' },
        { type: 'output', lane: 'hi', text: tr },
        { type: 'turn', lane: 'en' },
        { type: 'turn', lane: 'hi' },
      ]);
      expect(s.entries.map((e) => [e.who, e.tr])).toEqual([['t', tr]]);
    }
  });

  it('cuts a long translation at a sentence end', () => {
    const long = [1, 2, 3, 4, 5, 6, 7].map((n) => `This is long sentence ${n} that keeps going.`).join(' ');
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

  // Pixel 6 log, 2026-12-10: the class's Hindi heard as Vietnamese by both lanes, flagged as
  // "English → हिंदी" ("it said English when it was actually Hindi").
  it('treats Hindi heard as Vietnamese as the class, not as English', () => {
    const viet = 'đấy là vậy. À vậy vậy. Thế thì cũng thôi. Và đấy là là tôi cũng bảo thế.';
    let s = run([
      { type: 'input', lane: 'hi', text: viet },
      { type: 'input', lane: 'en', text: viet },
    ]);
    expect(liveEntry(s)?.who).toBe('s');
    s = run([
      { type: 'input', lane: 'hi', text: viet },
      { type: 'input', lane: 'en', text: viet },
      { type: 'output', lane: 'hi', text: 'यही है तो। अरे तो तो। तो तो भी ठीक है।' },
      { type: 'output', lane: 'en', text: "That's it. Oh, so so. So it's fine too." },
    ]);
    expect(liveEntry(s)?.who).toBe('s');
    s = reduce(reduce(s, { type: 'turn', lane: 'hi' }), { type: 'turn', lane: 'en' });
    expect(s.entries).toEqual([expect.objectContaining({ who: 's', tr: "That's it. Oh, so so. So it's fine too." })]);
  });

  it('still treats plain English as yours', () => {
    expect(offTrack('Okay everyone, today we are going to read the story about the river and the mountain.')).toBeNull();
  });

  it('shows a looping line once or twice, not a minute of it', () => {
    const loop = 'Huh? So that\'s it. ' + "Oh, so that's it. So that's it. ".repeat(12) + 'Should I go?';
    expect(unloop(loop)).toBe("Huh? So that's it. Oh, so that's it. So that's it. Oh, so that's it. So that's it. Should I go?");
    expect(unloop('No. No. No. No.')).toBe('No. No. ');
    expect(unloop('One. Two. Three.')).toBe('One. Two. Three.');
  });

  it('spots a lane hearing the wrong language or looping', () => {
    expect(offTrack('À vậy. Thế thì vậy. Thế thì mình cũng thấy. Thật ra thì nó cũng rất là bình thường thôi.')).toBe('language');
    expect(offTrack('啊,这个啊,我我不想再来了,所以我也觉得哎呀,我也不是那样的人,我也不是嗯那我就算了,所以我也觉得哎呀我也不是')).toBe('language');
    expect(offTrack("So that's it. ".repeat(10))).toBe('loop');
    expect(offTrack('आज हम नदी और पहाड़ की कहानी पढ़ेंगे, फिर सब बताएंगे कि उन्हें क्या पसंद आया।')).toBeNull();
    expect(offTrack('Thế thì')).toBeNull(); // too little to judge
  });

  // Log 2026-12-10: the class's Hindi written in Gujarati letters. Judged by script alone it looked
  // like "not Hindi", so the into-English lane's real translation was dropped as an echo of English.
  it('treats Hindi heard in Gujarati letters as Hindi', () => {
    const guj = 'આ કન્વર્ઝેશન ક્યાં પહોંચશે તમને અત્યારે લાગી રહ્યું છે કે કંઈ નથી થવાનું.';
    let s = run([
      { type: 'input', lane: 'en', text: guj },
      { type: 'input', lane: 'hi', text: guj },
      { type: 'output', lane: 'hi', text: 'यह बातचीत कहाँ तक जाएगी, आपको अभी लग रहा है कि कुछ नहीं होने वाला।' },
      { type: 'output', lane: 'en', text: "Where will this conversation go, you feel like nothing's going to happen." },
    ]);
    expect(liveEntry(s)).toMatchObject({ who: 's', tr: "Where will this conversation go, you feel like nothing's going to happen." });
    s = reduce(reduce(s, { type: 'turn', lane: 'hi' }), { type: 'turn', lane: 'en' });
    expect(s.entries).toEqual([expect.objectContaining({ who: 's' })]);
  });
});
