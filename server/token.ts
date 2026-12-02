// Mints a short-lived Gemini token so the browser never sees the API key.
// Used by the Vercel function (api/token.ts) and the Vite dev server (vite.config.ts).
import { GoogleGenAI } from '@google/genai';
import { MODEL, isLane, liveConfig, type Lane } from './liveConfig.js';

export { MODEL };

export interface TokenEnv {
  GEMINI_API_KEY?: string;
  APP_PASSCODE?: string;
}

export type CreateToken = (apiKey: string, lane: Lane) => Promise<string>;

export const createGeminiToken: CreateToken = async (apiKey, lane) => {
  const ai = new GoogleGenAI({ apiKey });
  const now = Date.now();
  const token = await ai.authTokens.create({
    config: {
      uses: 1, // one Live session per token; the panel asks again when it reconnects
      newSessionExpireTime: new Date(now + 2 * 60_000).toISOString(),
      expireTime: new Date(now + 3 * 3600_000).toISOString(),
      // Lock the whole setup, target language included, into the token. With only the model
      // locked, Gemini ignored the client's translationConfig and translated everything to English.
      liveConnectConstraints: { model: MODEL, config: liveConfig(lane) },
      lockAdditionalFields: [],
      httpOptions: { apiVersion: 'v1alpha' },
    },
  });
  if (!token.name) throw new Error('Gemini returned no token');
  return token.name;
};

export interface TokenResult {
  status: number;
  body: { token?: string; model?: string; error?: string };
}

export async function handleTokenRequest(
  passcode: string | null,
  lane: string | null,
  env: TokenEnv,
  create: CreateToken = createGeminiToken,
): Promise<TokenResult> {
  if (!env.GEMINI_API_KEY || !env.APP_PASSCODE) {
    return { status: 500, body: { error: 'Server is missing GEMINI_API_KEY or APP_PASSCODE.' } };
  }
  if (passcode !== env.APP_PASSCODE) return { status: 401, body: { error: 'Wrong passcode.' } };
  if (!isLane(lane)) return { status: 400, body: { error: 'x-lane must be "hi" or "en".' } };
  try {
    return { status: 200, body: { token: await create(env.GEMINI_API_KEY, lane), model: MODEL } };
  } catch (e) {
    return { status: 502, body: { error: `Could not get a Gemini token: ${(e as Error).message}` } };
  }
}
