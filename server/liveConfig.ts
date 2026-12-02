// The Live Translate setup for each lane. Shared by the token server (which locks it into the
// ephemeral token) and the browser (which sends the same config when it connects).
import { Modality, type LiveConnectConfig } from '@google/genai';

export const MODEL = 'gemini-3.5-live-translate-preview';
export type Lane = 'hi' | 'en';
export const isLane = (v: unknown): v is Lane => v === 'hi' || v === 'en';

export function liveConfig(lane: Lane): LiveConnectConfig {
  return {
    responseModalities: [Modality.AUDIO], // spoken audio is ignored; we use the transcripts
    translationConfig: { targetLanguageCode: lane, echoTargetLanguage: false },
    // Only English and Hindi are spoken in class; without hints it sometimes hears Vietnamese.
    inputAudioTranscription: { languageCodes: ['en', 'hi'] },
    outputAudioTranscription: {},
  };
}
