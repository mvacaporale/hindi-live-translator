import { describe, expect, it, vi } from 'vitest';
import { handleTokenRequest } from '../server/token';

const env = { GEMINI_API_KEY: 'key', APP_PASSCODE: 'chai' };

describe('token endpoint', () => {
  it('refuses when the server is not configured', async () => {
    const r = await handleTokenRequest('chai', 'hi', {}, vi.fn());
    expect(r.status).toBe(500);
  });

  it('refuses a wrong passcode without calling Gemini', async () => {
    const create = vi.fn();
    const r = await handleTokenRequest('nope', 'hi', env, create);
    expect(r.status).toBe(401);
    expect(create).not.toHaveBeenCalled();
  });

  it('returns a token for the right passcode', async () => {
    const create = vi.fn().mockResolvedValue('auth_tokens/abc');
    const r = await handleTokenRequest('chai', 'en', env, create);
    expect(create).toHaveBeenCalledWith('key', 'en', 'gemini-4-live-translate');
    expect(r).toEqual({ status: 200, body: { token: 'auth_tokens/abc', model: 'gemini-4-live-translate' } });
  });

  it('uses the previous model when asked', async () => {
    const create = vi.fn().mockResolvedValue('auth_tokens/abc');
    const r = await handleTokenRequest('chai', 'hi', env, create, 'previous');
    expect(create).toHaveBeenCalledWith('key', 'hi', 'gemini-3.5-live-translate-preview');
    expect(r.body.model).toBe('gemini-3.5-live-translate-preview');
  });

  it('falls back to the previous model when Gemini 4 is refused', async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error('model not found')).mockResolvedValue('auth_tokens/old');
    const r = await handleTokenRequest('chai', 'hi', env, create, 'fast');
    expect(r).toEqual({ status: 200, body: { token: 'auth_tokens/old', model: 'gemini-3.5-live-translate-preview', fellBack: true } });
  });

  it('reports a Gemini failure as 502', async () => {
    const create = vi.fn().mockRejectedValue(new Error('quota'));
    const r = await handleTokenRequest('chai', 'hi', env, create);
    expect(create).toHaveBeenCalledTimes(2); // Gemini 4, then the previous model
    expect(r.status).toBe(502);
    expect(r.body.error).toContain('quota');
  });

  it('refuses a missing or unknown lane', async () => {
    expect((await handleTokenRequest('chai', null, env, vi.fn())).status).toBe(400);
    expect((await handleTokenRequest('chai', 'fr', env, vi.fn())).status).toBe(400);
  });
});

describe('lane config', () => {
  it('locks the target language per lane and hints English + Hindi', async () => {
    const { liveConfig } = await import('../server/liveConfig');
    expect(liveConfig('hi').translationConfig).toEqual({ targetLanguageCode: 'hi', echoTargetLanguage: false });
    expect(liveConfig('en').translationConfig?.targetLanguageCode).toBe('en');
    expect(liveConfig('en').inputAudioTranscription?.languageCodes).toEqual(['en', 'hi']);
  });
});
