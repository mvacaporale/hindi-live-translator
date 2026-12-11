// A recorded clip (tap to record, tap again to send; on the panel or a joined phone): Gemini hears
// it and translates it the other way. The button says which language was spoken (`lang`); without
// it Gemini works it out. A plain call, not Live, so the
// key stays on the server and the passcode keeps strangers from spending it.
import { GoogleGenAI, Type } from '@google/genai';
import { TEXT_MODEL, tryModels, type TranslateEnv } from './translate.js';
import { MAX_CLIP_SECONDS } from './remoteCode.js';

// 16 kHz mono 16-bit WAV is 32 KB a second, so a minute is ~2.6 MB as base64 (Vercel takes 4.5 MB).
const MAX_B64 = Math.ceil(((MAX_CLIP_SECONDS + 2) * 32_000 + 44) / 3) * 4;
const MIME = /^audio\/(wav|x-wav|webm|ogg|mpeg|mp4|aac|flac)$/;

const INSTRUCTION =
  'You hear one short recording from a classroom where a teacher speaks English and children speak ' +
  'Hindi (sometimes mixed with English words). Transcribe exactly what was said, decide whether it ' +
  'is mainly English or mainly Hindi, and translate it into the other language: English into ' +
  'natural, simple spoken Hindi in Devanagari for children; Hindi into natural spoken English. ' +
  'Write Hindi transcripts in Devanagari. Keep names as they are. If there is no speech, return ' +
  'empty strings.';

const SCHEMA = {
  type: Type.OBJECT,
  properties: {
    heard: { type: Type.STRING, description: 'What was said, as spoken.' },
    lang: { type: Type.STRING, enum: ['en', 'hi'], description: 'The language mainly spoken.' },
    translation: { type: Type.STRING, description: 'The translation into the other language.' },
  },
  required: ['heard', 'lang', 'translation'],
};

export interface Clip { heard: string; lang: 'en' | 'hi'; translation: string }
type TranslateAudio = (apiKey: string, b64: string, mime: string, model: string, lang?: 'en' | 'hi') => Promise<Clip>;

const SPOKEN = { en: 'The speaker is speaking English (the teacher).', hi: 'The speaker is speaking Hindi (a child), maybe with some English words.' };

export const geminiClip: TranslateAudio = async (apiKey, b64, mime, model, lang) => {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
  const r = await tryModels(model, (m, thinking) => ai.models.generateContent({
    model: m,
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: b64 } }] }],
    config: {
      systemInstruction: lang ? `${INSTRUCTION} ${SPOKEN[lang]}` : INSTRUCTION, temperature: 0.2, responseMimeType: 'application/json', responseSchema: SCHEMA,
      ...(thinking ? { thinkingConfig: thinking } : {}),
    },
  }));
  return JSON.parse(r.text ?? '{}') as Clip;
};

interface ClipResult {
  status: number;
  // who: 't' = English said (translation in Hindi), 's' = Hindi said (translation in English)
  body: { who?: 't' | 's'; src?: string; tr?: string; error?: string };
}

export async function handleClipRequest(
  passcode: string | null,
  body: unknown,
  env: TranslateEnv,
  translate: TranslateAudio = geminiClip,
): Promise<ClipResult> {
  if (!env.GEMINI_API_KEY || !env.APP_PASSCODE) {
    return { status: 500, body: { error: 'Server is missing GEMINI_API_KEY or APP_PASSCODE.' } };
  }
  if (passcode !== env.APP_PASSCODE) return { status: 401, body: { error: 'Wrong passcode.' } };
  const b = (body ?? {}) as Record<string, unknown>;
  const audio = typeof b.audio === 'string' ? b.audio : '';
  const mime = typeof b.mime === 'string' ? b.mime.split(';')[0] : 'audio/wav';
  if (!audio || !/^[A-Za-z0-9+/]+=*$/.test(audio)) return { status: 400, body: { error: 'No recording.' } };
  if (audio.length > MAX_B64) return { status: 413, body: { error: `Recordings can be ${MAX_CLIP_SECONDS} s at most.` } };
  if (!MIME.test(mime)) return { status: 400, body: { error: 'Unknown audio type.' } };
  try {
    const lang = b.lang === 'en' || b.lang === 'hi' ? b.lang : undefined;
    const c = await translate(env.GEMINI_API_KEY, audio, mime, env.GEMINI_TEXT_MODEL || TEXT_MODEL, lang);
    const src = String(c.heard ?? '').trim(), tr = String(c.translation ?? '').trim();
    if (!src || !tr) return { status: 422, body: { error: 'No speech heard in the recording.' } };
    // The button decides; without one, the script (when the model's label disagrees with what it wrote).
    const hindi = lang ? lang === 'hi' : /[\u0900-\u097F]/.test(src) ? true : /[\u0900-\u097F]/.test(tr) ? false : c.lang === 'hi';
    return { status: 200, body: { who: hindi ? 's' : 't', src: src.slice(0, 1000), tr: tr.slice(0, 1000) } };
  } catch (e) {
    return { status: 502, body: { error: `Translation failed: ${(e as Error).message}` } };
  }
}
