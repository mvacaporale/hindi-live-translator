import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VOICE, VOICE_STYLES, handleSpeakRequest } from '../server/speak';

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

  it('defaults to the soft voice: gentle voice, steady and slightly slow', async () => {
    const f = vi.fn().mockResolvedValue(new Response(audio, { status: 200 }));
    const r = await handleSpeakRequest('chai', ' नमस्ते ', env, f);
    expect(r.status).toBe(200);
    expect(await new Response((r as { audio: ReadableStream }).audio).arrayBuffer()).toEqual(audio);
    const [url, init] = f.mock.calls[0];
    expect(url).toContain(`/v1/text-to-speech/${VOICE_STYLES.soft.voice}/stream`);
    expect(init.headers['xi-api-key']).toBe('el');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ text: 'नमस्ते', model_id: 'eleven_flash_v2_5', language_code: 'hi' });
    expect(body.voice_settings.stability).toBeGreaterThanOrEqual(0.75);
    expect(body.voice_settings.speed).toBeLessThan(1);
  });

  it('speaks English translations with language_code en', async () => {
    const f = vi.fn().mockResolvedValue(new Response(audio, { status: 200 }));
    await handleSpeakRequest('chai', 'Can people live on Jupiter?', env, f, 'soft', 'en');
    await handleSpeakRequest('chai', 'हाँ', env, f, 'soft', 'fr');
    expect(f.mock.calls.map((c) => JSON.parse(c[1].body).language_code)).toEqual(['en', 'hi']);
  });

  it('"clear" uses the configured voice; unknown styles fall back to soft', async () => {
    const f = vi.fn().mockImplementation(() => Promise.resolve(new Response(audio, { status: 200 })));
    await handleSpeakRequest('chai', 'हाँ', { ...env, ELEVENLABS_VOICE_ID: 'v123' }, f, 'clear');
    await handleSpeakRequest('chai', 'हाँ', env, f, 'clear');
    await handleSpeakRequest('chai', 'हाँ', env, f, 'shouty');
    expect(f.mock.calls.map((c) => c[0].split('/')[5].split('?')[0])).toEqual(['v123', DEFAULT_VOICE, VOICE_STYLES.soft.voice]);
  });

  it('falls back to the configured voice when a preset voice is missing', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(new Response('{"detail":{"status":"voice_not_found"}}', { status: 404 }))
      .mockResolvedValueOnce(new Response(audio, { status: 200 }));
    const r = await handleSpeakRequest('chai', 'हाँ', env, f, 'warm');
    expect(r.status).toBe(200);
    expect(f.mock.calls[1][0]).toContain(`/text-to-speech/${DEFAULT_VOICE}`);
    expect(JSON.parse(f.mock.calls[1][1].body).voice_settings).toEqual(VOICE_STYLES.warm.settings);
  });

  it('reports ElevenLabs errors', async () => {
    const f = vi.fn().mockResolvedValue(new Response('quota exceeded', { status: 429 }));
    const r = await handleSpeakRequest('chai', 'हाँ', env, f);
    expect(r).toEqual({ status: 502, error: 'ElevenLabs 429: quota exceeded' });
  });

  it('"satyam" uses Satyam\'s voice', async () => {
    const f = vi.fn().mockImplementation(() => Promise.resolve(new Response(audio, { status: 200 })));
    await handleSpeakRequest('chai', 'हाँ', env, f, 'satyam');
    expect(f.mock.calls[0][0]).toContain('/m7eAJqWZ5ELoA8qyQxVw/');
  });

  it('"custom" uses the cloned voice', async () => {
    const f = vi.fn().mockImplementation(() => Promise.resolve(new Response(audio, { status: 200 })));
    await handleSpeakRequest('chai', 'हाँ', env, f, 'custom');
    expect(f.mock.calls[0][0]).toContain('iqMokyb1H60iIJ0NoSfi');
  });
});
