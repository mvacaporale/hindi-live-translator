// Vercel function: POST /api/token with header x-passcode -> { token, model }
import { handleTokenRequest } from '../server/token.js';

export async function POST(request: Request): Promise<Response> {
  const r = await handleTokenRequest(request.headers.get('x-passcode'), process.env);
  return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
}
