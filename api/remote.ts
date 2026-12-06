// Vercel function: the phone remote's room (server/remote.ts). Header x-passcode on both.
// GET /api/remote?code=1234&role=host|remote&...  long-polls for commands (laptop) or state (phone)
// POST /api/remote { code, cmd } (phone) or { code, state } (laptop)
import { handleRemoteGet, handleRemotePost } from '../server/remote.js';

export const maxDuration = 30; // a long poll waits up to 20 s

const json = (r: { status: number; body: unknown }) =>
  Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  return json(await handleRemoteGet(request.headers.get('x-passcode'), params, process.env));
}

export async function POST(request: Request): Promise<Response> {
  const body = await request.json().catch(() => ({}));
  return json(await handleRemotePost(request.headers.get('x-passcode'), body, process.env));
}
