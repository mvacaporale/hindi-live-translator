// Text-to-speech for the translations (Hindi, or English with lang 'en'), through ElevenLabs. Like the token endpoint, the key
// stays on the server and the passcode keeps strangers from spending it.
import type { TokenEnv } from './token.js';

interface SpeakEnv extends TokenEnv {
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_VOICE_ID?: string;
  ELEVENLABS_MODEL?: string;
}

// A premade voice every ElevenLabs account has; set ELEVENLABS_VOICE_ID for a Hindi-native voice.
export const DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM';
// Flash v2.5 is ElevenLabs' low-latency multilingual model and takes language_code "hi".
const DEFAULT_MODEL = 'eleven_flash_v2_5';
const MAX_CHARS = 600;

// Voice styles the panel offers. Kids asked for a softer voice, so "soft" is the default: a gentle
// voice, steadier delivery (higher stability, no added style) and slightly slower speech.
// voice_settings fields: https://elevenlabs.io/docs/api-reference/text-to-speech
export const VOICE_STYLES = {
  soft: { voice: 'EXAVITQu4vr4xnSDxMaL', settings: { stability: 0.8, similarity_boost: 0.7, style: 0, use_speaker_boost: false, speed: 0.9 } },
  warm: { voice: 'pFZP5JQG7iQjIQuC4Bku', settings: { stability: 0.7, similarity_boost: 0.75, style: 0, use_speaker_boost: false, speed: 0.95 } },
  // Michaelangelo's own cloned voice (ElevenLabs Instant Voice Clone, 2026-12-02).
  custom: { voice: 'iqMokyb1H60iIJ0NoSfi', settings: { stability: 0.7, similarity_boost: 0.85, style: 0, use_speaker_boost: true, speed: 0.95 } },
  // His friend Satyam's voice (ElevenLabs voice id he supplied, 2026-12-02).
  satyam: { voice: 'm7eAJqWZ5ELoA8qyQxVw', settings: { stability: 0.7, similarity_boost: 0.85, style: 0, use_speaker_boost: true, speed: 0.95 } },
  clear: { voice: '', settings: { stability: 0.5, similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed: 1 } },
} as const;
type VoiceStyle = keyof typeof VOICE_STYLES;
const isVoiceStyle = (v: unknown): v is VoiceStyle => typeof v === 'string' && v in VOICE_STYLES;

type SpeakResult =
  | { status: 200; audio: ReadableStream<Uint8Array> } // streamed as ElevenLabs makes it
  | { status: number; error: string };

// GET /api/speak: the panel calls this every few minutes while the voice is on, so the function
// is already running (no cold start) and holds an open connection to ElevenLabs when a line comes.
// It sends no key and no text, so it costs nothing.
export async function warmSpeech(fetchImpl: typeof fetch = fetch): Promise<void> {
  await fetchImpl('https://api.elevenlabs.io/v1/models', { method: 'HEAD', signal: AbortSignal.timeout(2000) }).catch(() => {});
}

export async function handleSpeakRequest(
  passcode: string | null,
  text: unknown,
  env: SpeakEnv,
  fetchImpl: typeof fetch = fetch,
  style: unknown = 'soft',
  lang: unknown = 'hi', // 'en' for the English translations of what the class said
): Promise<SpeakResult> {
  if (!env.ELEVENLABS_API_KEY || !env.APP_PASSCODE) {
    return { status: 500, error: 'Server is missing ELEVENLABS_API_KEY or APP_PASSCODE.' };
  }
  if (passcode !== env.APP_PASSCODE) return { status: 401, error: 'Wrong passcode.' };
  if (typeof text !== 'string' || !text.trim()) return { status: 400, error: 'Nothing to say.' };

  const preset = VOICE_STYLES[isVoiceStyle(style) ? style : 'soft'];
  // "clear" is the configured voice (ELEVENLABS_VOICE_ID) or the original default.
  const fallback = env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE;
  const call = (voice: string) => fetchImpl(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=mp3_44100_64`, {
    method: 'POST',
    headers: { 'xi-api-key': env.ELEVENLABS_API_KEY!, 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify({
      text: (text as string).trim().slice(0, MAX_CHARS),
      model_id: env.ELEVENLABS_MODEL || DEFAULT_MODEL,
      language_code: lang === 'en' ? 'en' : 'hi',
      voice_settings: preset.settings,
    }),
  });
  const voice = preset.voice || fallback;
  let r = await call(voice);
  // A preset voice missing from this account falls back to the configured one, same settings.
  if (!r.ok && (r.status === 404 || r.status === 400) && voice !== fallback) {
    const body = await r.clone().text().catch(() => '');
    if (r.status === 404 || /voice/i.test(body)) r = await call(fallback);
  }
  if (!r.ok) {
    const detail = (await r.text().catch(() => '')).slice(0, 300);
    return { status: 502, error: `ElevenLabs ${r.status}: ${detail}` };
  }
  if (!r.body) return { status: 502, error: 'ElevenLabs sent no audio.' };
  return { status: 200, audio: r.body };
}
