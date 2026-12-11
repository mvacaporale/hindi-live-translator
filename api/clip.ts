// Vercel function: POST /api/clip with header x-passcode and JSON { audio (base64), mime }
// -> { who, src, tr }: a phone's recorded clip, transcribed and translated (server/clip.ts).
import { handleClipRequest } from '../server/clip.js';

export const maxDuration = 30;

export async function POST(request: Request): Promise<Response> {
  const body = await request.json().catch(() => ({}));
  const r = await handleClipRequest(request.headers.get('x-passcode'), body, process.env);
  return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
}
