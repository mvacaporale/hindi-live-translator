// Vercel function: POST /api/token with headers x-passcode, x-lane (hi|en) and optional x-model
// (fast|previous) -> { token, model, fellBack? }
import { handleTokenRequest } from '../server/token.js';

export async function POST(request: Request): Promise<Response> {
  const r = await handleTokenRequest(request.headers.get('x-passcode'), request.headers.get('x-lane'), process.env, undefined, request.headers.get('x-model'));
  return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
}
