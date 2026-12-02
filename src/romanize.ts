// Devanagari -> casual romanized Hindi ("Aaj hum grahon ke baare mein..." style), done locally.
// Rule-based: inherent "a" is dropped at word ends and in the usual middle-of-word spots
// (sabse, kamra), so it reads the way kids would type Hindi in Latin letters. Not perfect.

const VOWELS: Record<string, string> = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri',
  'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e',
};
const MATRAS: Record<string, string> = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
};
const CONS: Record<string, string> = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'क़': 'q', 'ख़': 'kh', 'ग़': 'gh', 'ज़': 'z', 'ड़': 'd', 'ढ़': 'dh', 'फ़': 'f', 'य़': 'y',
};
const NUKTA_BASE: Record<string, string> = { 'क': 'क़', 'ख': 'ख़', 'ग': 'ग़', 'ज': 'ज़', 'ड': 'ड़', 'ढ': 'ढ़', 'फ': 'फ़', 'य': 'य़' };
const NUKTA = '़';
const VIRAMA = '्';
const NASAL = new Set(['ं', 'ँ']);
const VISARGA = 'ः';
const DIGITS = '०१२३४५६७८९';

interface Syl {
  cons: string; // consonant sound, '' for a bare vowel
  vowel: string; // '' when the consonant has a virama
  inherent: boolean; // vowel is the implicit "a"
  nasal: boolean;
  visarga: boolean;
}

function romanizeWord(word: string): string {
  const chars = [...word.normalize('NFC')];
  const syls: Syl[] = [];
  for (let i = 0; i < chars.length; i++) {
    let c = chars[i];
    if (chars[i + 1] === NUKTA && NUKTA_BASE[c]) { c = NUKTA_BASE[c]; i++; }
    if (CONS[c] !== undefined) {
      syls.push({ cons: CONS[c], vowel: 'a', inherent: true, nasal: false, visarga: false });
    } else if (VOWELS[c] !== undefined) {
      syls.push({ cons: '', vowel: VOWELS[c], inherent: false, nasal: false, visarga: false });
    } else if (MATRAS[c] !== undefined && syls.length) {
      Object.assign(syls[syls.length - 1], { vowel: MATRAS[c], inherent: false });
    } else if (c === VIRAMA && syls.length) {
      Object.assign(syls[syls.length - 1], { vowel: '', inherent: false });
    } else if (NASAL.has(c) && syls.length) {
      syls[syls.length - 1].nasal = true;
    } else if (c === VISARGA && syls.length) {
      syls[syls.length - 1].visarga = true;
    } else {
      // Not Devanagari letters: keep as-is.
      syls.push({ cons: DIGITS.includes(c) ? String(DIGITS.indexOf(c)) : c, vowel: '', inherent: false, nasal: false, visarga: false });
    }
  }

  // Schwa deletion: drop the final inherent "a", then any inherent "a" between two voiced syllables.
  const letters = syls.filter((s) => s.cons || s.vowel);
  const last = letters[letters.length - 1];
  if (letters.length > 1 && last.inherent && !last.nasal) last.vowel = '';
  for (let i = 1; i < letters.length - 1; i++) {
    const s = letters[i];
    if (s.inherent && !s.nasal && letters[i - 1].vowel && letters[i + 1].vowel && letters[i + 1].cons) s.vowel = '';
  }

  let out = '';
  syls.forEach((s, i) => {
    let v = s.vowel;
    const isLast = i === syls.length - 1 && !s.nasal;
    if (isLast && v === 'ee' && s.cons) v = 'i';
    if (isLast && v === 'aa' && s.cons) v = 'a';
    if (isLast && v === 'oo' && s.cons) v = 'u';
    out += s.cons + v;
    if (s.nasal) {
      const next = syls[i + 1]?.cons ?? '';
      out += /^[pbm]/.test(next) ? 'm' : 'n';
    }
    if (s.visarga) out += 'h';
  });
  return out;
}

export function romanize(text: string): string {
  const out = text
    .replace(/[।॥]/g, '.')
    .replace(/[ऀ-ॿ]+/g, (w) => romanizeWord(w));
  // Capitalize the start of each sentence.
  return out.replace(/(^|[.!?]\s+)([a-z])/g, (_, p, ch) => p + ch.toUpperCase());
}
