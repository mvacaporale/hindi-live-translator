// The Live Translate setup for each lane. Shared by the token server (which locks it into the
// ephemeral token) and the browser (which sends the same config when it connects).
import { Modality, type LiveConnectConfig } from '@google/genai';

// "fast" is Gemini 4 Live Translate (Google's drop-in successor, about twice as quick to start
// translating, better at ignoring its own voice from the speaker). "previous" is the model the panel
// used until 2026-12-11, kept as a switch in Settings and as the fallback if Gemini 4 is refused.
export const MODELS = {
  fast: 'gemini-4-live-translate',
  previous: 'gemini-3.5-live-translate-preview',
} as const;
export type ModelChoice = keyof typeof MODELS;
export const isModelChoice = (v: unknown): v is ModelChoice => typeof v === 'string' && v in MODELS;
export type Lane = 'hi' | 'en';
export const isLane = (v: unknown): v is Lane => v === 'hi' || v === 'en';

export function liveConfig(lane: Lane): LiveConnectConfig {
  return {
    // The Hindi lane's spoken audio is the "Gemini" voice (src/nativeVoice.ts); captions use the transcripts.
    // No speechConfig: Gemini 4 then speaks in a voice that mirrors the speaker's own.
    responseModalities: [Modality.AUDIO],
    translationConfig: { targetLanguageCode: lane, echoTargetLanguage: false },
    // Only English and Hindi are spoken in class; without hints it sometimes hears Vietnamese.
    inputAudioTranscription: { languageCodes: ['en', 'hi'] },
    outputAudioTranscription: {},
  };
}
