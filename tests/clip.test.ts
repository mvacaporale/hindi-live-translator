import { describe, expect, it, vi } from 'vitest';
import { handleClipRequest } from '../server/clip';
import { encodeWav, toBase64 } from '../src/recorder';
import { cleanCmd } from '../server/remote';
import { initialState, reduce } from '../src/transcript';

const env = { GEMINI_API_KEY: 'k', APP_PASSCODE: 'chai' };
const wav = toBase64(encodeWav([new Float32Array(1600)]));

describe('recorded clips', () => {
  it('encodes 16 kHz mono 16-bit WAV', () => {
    const w = encodeWav([new Float32Array([0, 1, -1]), new Float32Array([0.5])]);
    const v = new DataView(w.buffer);
    expect(String.fromCharCode(...w.subarray(0, 4))).toBe('RIFF');
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint32(40, true)).toBe(8);
    expect([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true)]).toEqual([0, 32767, -32768]);
  });

  it('needs the passcode and a recording of sensible size and type', async () => {
    const f = vi.fn();
    expect((await handleClipRequest('no', { audio: wav }, env, f)).status).toBe(401);
    expect((await handleClipRequest('chai', { audio: '' }, env, f)).status).toBe(400);
    expect((await handleClipRequest('chai', { audio: 'not base64!' }, env, f)).status).toBe(400);
    expect((await handleClipRequest('chai', { audio: 'A'.repeat(3_000_000) }, env, f)).status).toBe(413);
    expect((await handleClipRequest('chai', { audio: wav, mime: 'text/html' }, env, f)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it('the button’s language decides which side the line is on', async () => {
    const f = vi.fn().mockResolvedValue({ heard: 'mujhe paani chahiye', lang: 'en', translation: 'I want water' });
    const r = await handleClipRequest('chai', { audio: wav, mime: 'audio/wav', lang: 'hi' }, env, f);
    expect(r).toEqual({ status: 200, body: { who: 's', src: 'mujhe paani chahiye', tr: 'I want water' } });
    expect(f.mock.calls[0].slice(2)).toEqual(['audio/wav', expect.any(String), 'hi']);
  });

  it('without a language, the script decides; no speech is an error', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce({ heard: 'Sit down please', lang: 'hi', translation: 'कृपया बैठ जाओ' })
      .mockResolvedValueOnce({ heard: '', lang: 'en', translation: '' });
    expect((await handleClipRequest('chai', { audio: wav }, env, f)).body.who).toBe('t');
    expect((await handleClipRequest('chai', { audio: wav }, env, f)).status).toBe(422);
  });

  it('a clip from a phone becomes a finished caption line', () => {
    const cmd = cleanCmd({ do: 'clip', who: 's', src: ' पानी ', tr: 'Water', x: 1 });
    expect(cmd).toEqual({ do: 'clip', who: 's', src: 'पानी', tr: 'Water' });
    expect(cleanCmd({ do: 'clip', who: 'x', src: 'a', tr: 'b' })).toBeNull();
    expect(cleanCmd({ do: 'recording', on: false })).toEqual({ do: 'recording', on: false });
    const st = reduce(initialState(), { type: 'clip', who: 's', src: 'पानी', tr: 'Water' });
    expect(st.entries).toMatchObject([{ id: 1, who: 's', tr: 'Water', live: false, clip: true }]);
  });
});
