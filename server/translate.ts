// Typed English -> Hindi for the "type to say it" box. A plain text call to Gemini (not Live), so
// the key stays on the server and the passcode keeps strangers from spending it.
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { TokenEnv } from './token.js';

export interface TranslateEnv extends TokenEnv {
  GEMINI_TEXT_MODEL?: string;
}

// Fast Flash models, tried in order until one answers. The SDK defaults to API v1, where newer
// and alias model ids 404, so calls go to v1beta. The model that worked is remembered.
export const TEXT_MODEL = 'gemini-3.8-flash';
const FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-flash-latest'];
export const MAX_CHARS = 500;
const INSTRUCTION =
  'You translate what a teacher types in English into Hindi, to be read aloud to Hindi-speaking ' +
  'children in the classroom. Use natural, simple, everyday spoken Hindi in Devanagari script, the ' +
  'way the teacher would say it. Keep names as they are. Reply with only the Hindi, no quotes, ' +
  'notes or romanization.';

type TranslateText = (apiKey: string, text: string, model: string) => Promise<string>;

// Least thinking each model family accepts; a model that refuses it is retried without.
const fastThinking = (m: string) => (/gemini-2\./.test(m) ? { thinkingBudget: 0 } : { thinkingLevel: ThinkingLevel.MINIMAL });

let working: string | undefined;

// Runs a call on the first model that answers: the remembered one, `model`, then the fallbacks,
// each with the least thinking first. Shared with the phone's recorded clips (server/clip.ts).
export async function tryModels<T>(model: string, run: (m: string, thinking: object | undefined) => Promise<T>): Promise<T> {
  const models = [...new Set([working, model, ...FALLBACK_MODELS].filter((m): m is string => !!m))];
  const errors: string[] = [];
  for (const m of models) {
    for (const fast of [true, false]) {
      try {
        const r = await run(m, fast ? fastThinking(m) : undefined);
        working = m;
        return r;
      } catch (e) {
        const msg = (e as Error).message;
        errors.push(`${m}: ${msg.slice(0, 160)}`);
        if (/not.?found|404/i.test(msg)) break; // no such model: next one
        if (/permission|api key|401|403|quota|429/i.test(msg)) throw e; // same for every model
      }
    }
  }
  throw new Error(errors.join(' | '));
}

export const geminiTranslate: TranslateText = async (apiKey, text, model) => {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
  const r = await tryModels(model, (m, thinking) => ai.models.generateContent({
    model: m,
    contents: text,
    config: { systemInstruction: INSTRUCTION, temperature: 0.2, ...(thinking ? { thinkingConfig: thinking } : {}) },
  }));
  return r.text ?? '';
};

interface TranslateResult {
  status: number;
  body: { hi?: string; error?: string };
}

// Strips stray quotes or a "Hindi:" label a model sometimes adds.
const clean = (s: string) => s.trim().replace(/^(hindi|हिंदी)\s*:\s*/i, '').replace(/^["“'«]+|["”'»]+$/g, '').trim();

export async function handleTranslateRequest(
  passcode: string | null,
  text: unknown,
  env: TranslateEnv,
  translate: TranslateText = geminiTranslate,
): Promise<TranslateResult> {
  if (!env.GEMINI_API_KEY || !env.APP_PASSCODE) {
    return { status: 500, body: { error: 'Server is missing GEMINI_API_KEY or APP_PASSCODE.' } };
  }
  if (passcode !== env.APP_PASSCODE) return { status: 401, body: { error: 'Wrong passcode.' } };
  if (typeof text !== 'string' || !text.trim()) return { status: 400, body: { error: 'Nothing to translate.' } };
  try {
    const hi = clean(await translate(env.GEMINI_API_KEY, text.trim().slice(0, MAX_CHARS), env.GEMINI_TEXT_MODEL || TEXT_MODEL));
    if (!hi) return { status: 502, body: { error: 'Gemini returned no translation.' } };
    return { status: 200, body: { hi } };
  } catch (e) {
    return { status: 502, body: { error: `Translation failed: ${(e as Error).message}` } };
  }
}
