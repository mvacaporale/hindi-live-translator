// Vercel function: POST /api/token with headers x-passcode and x-lane (hi|en) -> { token, model }
import { handleTokenRequest } from '../server/token.js';

export async function POST(request: Request): Promise<Response> {
  const r = await handleTokenRequest(request.headers.get('x-passcode'), request.headers.get('x-lane'), process.env);
  return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
}
