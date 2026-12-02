// ?demo plays a scripted lesson through the same event path as the real sessions,
// so the panel can be tried (and screenshotted) without a mic or an API key.
import type { Lane, TranscriptEvent } from './transcript';

const SCRIPT: { lane: Lane; src: string; tr: string }[] = [
  { lane: 'hi', src: "Good morning everyone! Today we're learning about the planets.", tr: 'सुप्रभात सबको! आज हम ग्रहों के बारे में सीखेंगे।' },
  { lane: 'en', src: 'सबसे बड़ा ग्रह कौन सा है?', tr: 'Which planet is the biggest?' },
  { lane: 'hi', src: 'Great question! Jupiter is the biggest planet.', tr: 'बहुत अच्छा सवाल! बृहस्पति सबसे बड़ा ग्रह है।' },
  { lane: 'en', src: 'क्या बृहस्पति पर लोग रह सकते हैं?', tr: 'Can people live on Jupiter?' },
  { lane: 'hi', src: 'No, it is made of gas, so there is no ground to stand on.', tr: 'नहीं, यह गैस से बना है, इसलिए वहाँ खड़े होने के लिए ज़मीन नहीं है।' },
  { lane: 'en', src: 'और पृथ्वी कितनी बड़ी है?', tr: 'And how big is Earth?' },
  { lane: 'hi', src: 'About eleven Earths would fit across Jupiter.', tr: 'बृहस्पति की चौड़ाई में लगभग ग्यारह पृथ्वियाँ समा जाएँगी।' },
];

// Each line as a list of events, one tick apart: words heard, translation streaming, turn ends.
function lineEvents(line: (typeof SCRIPT)[number]): TranscriptEvent[][] {
  const other: Lane = line.lane === 'hi' ? 'en' : 'hi';
  const ticks: TranscriptEvent[][] = [];
  const words = line.src.split(' ');
  words.forEach((w, i) => {
    const text = (i ? ' ' : '') + w;
    ticks.push([{ type: 'input', lane: line.lane, text }, { type: 'input', lane: other, text }]);
  });
  const trWords = line.tr.split(' ');
  for (let i = 0; i < trWords.length; i += 2) {
    ticks.push([{ type: 'output', lane: line.lane, text: (i ? ' ' : '') + trWords.slice(i, i + 2).join(' ') }]);
  }
  ticks.push([{ type: 'turn', lane: line.lane }, { type: 'turn', lane: other }]);
  for (let i = 0; i < 10; i++) ticks.push([]); // pause between lines
  return ticks;
}

export function demoTicks(): TranscriptEvent[][] {
  return SCRIPT.flatMap(lineEvents);
}

export function startDemo(emit: (ev: TranscriptEvent) => void, isPaused: () => boolean, ms = 220): () => void {
  const ticks = demoTicks();
  let i = 0;
  const timer = setInterval(() => {
    if (isPaused()) return;
    if (i === ticks.length) { i = 0; emit({ type: 'clear' }); }
    ticks[i++].forEach(emit);
  }, ms);
  return () => clearInterval(timer);
}
