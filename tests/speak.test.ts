import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VOICE, handleSpeakRequest } from '../server/speak';

const env = { ELEVENLABS_API_KEY: 'el', APP_PASSCODE: 'chai' };
const audio = new Uint8Array([1, 2, 3]).buffer;

describe('speak endpoint', () => {
  it('refuses when not configured, on a wrong passcode, and with no text', async () => {
    const f = vi.fn();
    expect((await handleSpeakRequest('chai', 'नमस्ते', { APP_PASSCODE: 'chai' }, f)).status).toBe(500);
    expect((await handleSpeakRequest('no', 'नमस्ते', env, f)).status).toBe(401);
    expect((await handleSpeakRequest('chai', '  ', env, f)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it('calls ElevenLabs with the key, voice, Hindi and the text, and returns the audio', async () => {
    const f = vi.fn().mockResolvedValue(new Response(audio, { status: 200 }));
    const r = await handleSpeakRequest('chai', ' नमस्ते ', env, f);
    expect(r).toEqual({ status: 200, audio });
    const [url, init] = f.mock.calls[0];
    expect(url).toContain(`/v1/text-to-speech/${DEFAULT_VOICE}`);
    expect(init.headers['xi-api-key']).toBe('el');
    expect(JSON.parse(init.body)).toEqual({ text: 'नमस्ते', model_id: 'eleven_flash_v2_5', language_code: 'hi' });
  });

  it('uses the configured voice and reports ElevenLabs errors', async () => {
    const f = vi.fn().mockResolvedValue(new Response('quota exceeded', { status: 429 }));
    const r = await handleSpeakRequest('chai', 'हाँ', { ...env, ELEVENLABS_VOICE_ID: 'v123' }, f);
    expect(f.mock.calls[0][0]).toContain('/text-to-speech/v123');
    expect(r).toEqual({ status: 502, error: 'ElevenLabs 429: quota exceeded' });
  });
});
