// Vercel function: POST /api/translate with header x-passcode and JSON { text } -> { hi }
import { handleTranslateRequest } from '../server/translate.js';

export async function POST(request: Request): Promise<Response> {
  const body = await request.json().catch(() => ({}));
  const r = await handleTranslateRequest(request.headers.get('x-passcode'), body.text, process.env);
  return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
}
