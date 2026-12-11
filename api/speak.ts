// Vercel function: POST /api/speak with header x-passcode and JSON { text, style?, lang? } -> audio/mpeg
import { handleSpeakRequest, warmSpeech } from '../server/speak.js';

// GET keeps the function warm (see warmSpeech).
export async function GET(): Promise<Response> {
  await warmSpeech();
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

export async function POST(request: Request): Promise<Response> {
  const body = await request.json().catch(() => ({}));
  const r = await handleSpeakRequest(request.headers.get('x-passcode'), body.text, process.env, fetch, body.style, body.lang);
  if ('audio' in r) return new Response(r.audio, { headers: { 'content-type': 'audio/mpeg', 'cache-control': 'no-store' } });
  return Response.json({ error: r.error }, { status: r.status });
}
