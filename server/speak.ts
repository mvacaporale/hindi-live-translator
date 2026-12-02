// Text-to-speech for the Hindi translations, through ElevenLabs. Like the token endpoint, the key
// stays on the server and the passcode keeps strangers from spending it.
import type { TokenEnv } from './token.js';

export interface SpeakEnv extends TokenEnv {
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_VOICE_ID?: string;
  ELEVENLABS_MODEL?: string;
}

// A premade voice every ElevenLabs account has; set ELEVENLABS_VOICE_ID for a Hindi-native voice.
export const DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM';
// Flash v2.5 is ElevenLabs' low-latency multilingual model and takes language_code "hi".
export const DEFAULT_MODEL = 'eleven_flash_v2_5';
export const MAX_CHARS = 600;

export type SpeakResult =
  | { status: 200; audio: ArrayBuffer }
  | { status: number; error: string };

export async function handleSpeakRequest(
  passcode: string | null,
  text: unknown,
  env: SpeakEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<SpeakResult> {
  if (!env.ELEVENLABS_API_KEY || !env.APP_PASSCODE) {
    return { status: 500, error: 'Server is missing ELEVENLABS_API_KEY or APP_PASSCODE.' };
  }
  if (passcode !== env.APP_PASSCODE) return { status: 401, error: 'Wrong passcode.' };
  if (typeof text !== 'string' || !text.trim()) return { status: 400, error: 'Nothing to say.' };

  const voice = env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE;
  const r = await fetchImpl(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_64`, {
    method: 'POST',
    headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify({
      text: text.trim().slice(0, MAX_CHARS),
      model_id: env.ELEVENLABS_MODEL || DEFAULT_MODEL,
      language_code: 'hi',
    }),
  });
  if (!r.ok) {
    const detail = (await r.text().catch(() => '')).slice(0, 300);
    return { status: 502, error: `ElevenLabs ${r.status}: ${detail}` };
  }
  return { status: 200, audio: await r.arrayBuffer() };
}
