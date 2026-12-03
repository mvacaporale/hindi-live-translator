// Vercel function: GET /api/usage?days=7 with header x-passcode -> { sessions, events } as JSON
import { handleUsageRequest } from '../server/usage.js';

export async function GET(request: Request): Promise<Response> {
  const days = new URL(request.url).searchParams.get('days');
  const r = await handleUsageRequest(request.headers.get('x-passcode'), days, process.env);
  return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
}
