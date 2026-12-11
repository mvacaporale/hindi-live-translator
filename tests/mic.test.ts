import { afterEach, describe, expect, it, vi } from 'vitest';

const err = (name: string) => Object.assign(new Error(name), { name });
function fakeMic(impl: (c: MediaStreamConstraints) => Promise<MediaStream>) {
  const getUserMedia = vi.fn(impl);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  return getUserMedia;
}
afterEach(() => vi.unstubAllGlobals());

describe('openMic', async () => {
  vi.stubGlobal('location', { origin: 'http://localhost' });
  const { openMic } = await import('../src/translator');
  vi.unstubAllGlobals();
  const stream = {} as MediaStream;

  it('falls back to the default mic when the saved one is gone', async () => {
    const gum = fakeMic(async (c) => {
      if ((c.audio as MediaTrackConstraints).deviceId) throw err('OverconstrainedError');
      return stream;
    });
    const fellBack = vi.fn();
    await expect(openMic('old-bluetooth', fellBack)).resolves.toBe(stream);
    expect(fellBack).toHaveBeenCalledOnce();
    expect(gum).toHaveBeenCalledTimes(2);
  });

  it('does not retry when the mic is blocked, and says so plainly', async () => {
    const gum = fakeMic(async () => { throw err('NotAllowedError'); });
    await expect(openMic('x', () => {})).rejects.toThrow(/blocked/);
    expect(gum).toHaveBeenCalledOnce();
  });

  it('words a missing mic plainly', async () => {
    fakeMic(async () => { throw err('NotFoundError'); });
    await expect(openMic(undefined, () => {})).rejects.toThrow(/No microphone found/);
  });
});
