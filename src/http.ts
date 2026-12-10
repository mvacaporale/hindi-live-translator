// Whether an error answer will keep coming however often it is retried: a wrong passcode, a bad
// request, or a server that isn't set up. Only our own functions' answers count, and those always
// carry a JSON `error`. A crash or timeout page from the host (Vercel's 500/502/503/504, plain
// text) is a hiccup and is retried, like a network error: one bad request must never stop the panel.
export function refused(status: number, body: { error?: unknown }, codes: number[]): boolean {
  return codes.includes(status) && typeof body.error === 'string';
}
