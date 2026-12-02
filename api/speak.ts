// Vercel function: POST /api/speak with header x-passcode and JSON { text, style? } -> audio/mpeg
import { handleSpeakRequest } from '../server/speak.js';

export async function POST(request: Request): Promise<Response> {
  const body = await request.json().catch(() => ({}));
  const r = await handleSpeakRequest(request.headers.get('x-passcode'), body.text, process.env, fetch, body.style);
  if ('audio' in r) return new Response(r.audio, { headers: { 'content-type': 'audio/mpeg', 'cache-control': 'no-store' } });
  return Response.json({ error: r.error }, { status: r.status });
}
