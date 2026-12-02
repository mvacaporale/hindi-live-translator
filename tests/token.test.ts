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
    expect(create).toHaveBeenCalledWith('key', 'en');
    expect(r).toEqual({ status: 200, body: { token: 'auth_tokens/abc', model: 'gemini-3.5-live-translate-preview' } });
  });

  it('reports a Gemini failure as 502', async () => {
    const r = await handleTokenRequest('chai', 'hi', env, vi.fn().mockRejectedValue(new Error('quota')));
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
