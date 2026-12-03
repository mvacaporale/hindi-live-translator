// Typed English -> Hindi for the "type to say it" box. A plain text call to Gemini (not Live), so
// the key stays on the server and the passcode keeps strangers from spending it.
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { TokenEnv } from './token.js';

export interface TranslateEnv extends TokenEnv {
  GEMINI_TEXT_MODEL?: string;
}

// A fast Flash model; if it is unavailable the call falls back to Google's moving Flash alias.
export const TEXT_MODEL = 'gemini-3.8-flash';
export const FALLBACK_MODEL = 'gemini-flash-latest';
export const MAX_CHARS = 500;
export const INSTRUCTION =
  'You translate what a teacher types in English into Hindi, to be read aloud to Hindi-speaking ' +
  'children in the classroom. Use natural, simple, everyday spoken Hindi in Devanagari script, the ' +
  'way the teacher would say it. Keep names as they are. Reply with only the Hindi, no quotes, ' +
  'notes or romanization.';

export type TranslateText = (apiKey: string, text: string, model: string) => Promise<string>;

export const geminiTranslate: TranslateText = async (apiKey, text, model) => {
  const ai = new GoogleGenAI({ apiKey });
  const run = (m: string, fast: boolean) => ai.models.generateContent({
    model: m,
    contents: text,
    config: {
      systemInstruction: INSTRUCTION,
      temperature: 0.2,
      ...(fast ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } } : {}),
    },
  });
  let r;
  try {
    r = await run(model, true);
  } catch {
    r = await run(FALLBACK_MODEL, false); // model retired or thinking level not accepted
  }
  return r.text ?? '';
};

export interface TranslateResult {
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
