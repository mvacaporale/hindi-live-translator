import { describe, expect, it, vi } from 'vitest';
import { handleTokenRequest } from '../server/token';

const env = { GEMINI_API_KEY: 'key', APP_PASSCODE: 'chai' };

describe('token endpoint', () => {
  it('refuses when the server is not configured', async () => {
    const r = await handleTokenRequest('chai', {}, vi.fn());
    expect(r.status).toBe(500);
  });

  it('refuses a wrong passcode without calling Gemini', async () => {
    const create = vi.fn();
    const r = await handleTokenRequest('nope', env, create);
    expect(r.status).toBe(401);
    expect(create).not.toHaveBeenCalled();
  });

  it('returns a token for the right passcode', async () => {
    const create = vi.fn().mockResolvedValue('auth_tokens/abc');
    const r = await handleTokenRequest('chai', env, create);
    expect(create).toHaveBeenCalledWith('key');
    expect(r).toEqual({ status: 200, body: { token: 'auth_tokens/abc', model: 'gemini-3.5-live-translate-preview' } });
  });

  it('reports a Gemini failure as 502', async () => {
    const r = await handleTokenRequest('chai', env, vi.fn().mockRejectedValue(new Error('quota')));
    expect(r.status).toBe(502);
    expect(r.body.error).toContain('quota');
  });
});
