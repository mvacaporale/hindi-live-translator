import { describe, expect, it, vi } from 'vitest';
import { MAX_CHARS, TEXT_MODEL, handleTranslateRequest } from '../server/translate';

const env = { GEMINI_API_KEY: 'key', APP_PASSCODE: 'chai' };

describe('translate endpoint', () => {
  it('refuses when not configured, on a wrong passcode, and with no text', async () => {
    const t = vi.fn();
    expect((await handleTranslateRequest('chai', 'hi', { APP_PASSCODE: 'chai' }, t)).status).toBe(500);
    expect((await handleTranslateRequest('no', 'hello', env, t)).status).toBe(401);
    expect((await handleTranslateRequest('chai', '   ', env, t)).status).toBe(400);
    expect((await handleTranslateRequest('chai', 42, env, t)).status).toBe(400);
    expect(t).not.toHaveBeenCalled();
  });

  it('returns the Hindi, trimmed and without stray quotes or labels', async () => {
    const t = vi.fn().mockResolvedValue(' Hindi: "चलो, किताबें खोलो।" ');
    const r = await handleTranslateRequest('chai', '  Open your books. ', env, t);
    expect(t).toHaveBeenCalledWith('key', 'Open your books.', TEXT_MODEL);
    expect(r).toEqual({ status: 200, body: { hi: 'चलो, किताबें खोलो।' } });
  });

  it('caps the text and lets GEMINI_TEXT_MODEL pick the model', async () => {
    const t = vi.fn().mockResolvedValue('ठीक है');
    await handleTranslateRequest('chai', 'a'.repeat(2000), { ...env, GEMINI_TEXT_MODEL: 'm2' }, t);
    expect(t.mock.calls[0][1]).toHaveLength(MAX_CHARS);
    expect(t.mock.calls[0][2]).toBe('m2');
  });

  it('reports a failure or an empty answer as 502', async () => {
    const fail = await handleTranslateRequest('chai', 'hello', env, vi.fn().mockRejectedValue(new Error('quota')));
    expect(fail.status).toBe(502);
    expect(fail.body.error).toContain('quota');
    expect((await handleTranslateRequest('chai', 'hello', env, vi.fn().mockResolvedValue('  '))).status).toBe(502);
  });
});

describe('gemini call', () => {
  it('uses API v1beta and moves to the next model when one is missing', async () => {
    vi.resetModules();
    const calls: { model: string; thinking: unknown; opts: unknown }[] = [];
    vi.doMock('@google/genai', () => ({
      ThinkingLevel: { MINIMAL: 'MINIMAL' },
      GoogleGenAI: class {
        constructor(public opts: unknown) {}
        models = {
          generateContent: async (req: { model: string; config: { thinkingConfig?: unknown } }) => {
            calls.push({ model: req.model, thinking: req.config.thinkingConfig, opts: this.opts });
            if (req.model === 'gemini-3.8-flash') throw new Error('{"error":{"code":404,"status":"NOT_FOUND"}}');
            if (req.config.thinkingConfig) throw new Error('400 INVALID_ARGUMENT thinking');
            return { text: 'नमस्ते' };
          },
        };
      },
    }));
    const { geminiTranslate } = await import('../server/translate');
    expect(await geminiTranslate('k', 'hello', 'gemini-3.8-flash')).toBe('नमस्ते');
    expect(calls.map((c) => c.model)).toEqual(['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.5-flash']);
    expect(calls[0].opts).toMatchObject({ httpOptions: { apiVersion: 'v1beta' } });
    expect(calls[1].thinking).toEqual({ thinkingBudget: 0 });
    calls.length = 0;
    await geminiTranslate('k', 'again', 'gemini-3.8-flash');
    expect(calls[0].model).toBe('gemini-2.5-flash'); // remembered
    vi.doUnmock('@google/genai');
  });
});
