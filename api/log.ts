// Vercel function: POST /api/log with header x-passcode and JSON { events } -> saves the usage log
import { handleLogRequest } from '../server/usage.js';

export async function POST(request: Request): Promise<Response> {
  const body = await request.json().catch(() => ({}));
  const r = await handleLogRequest(request.headers.get('x-passcode'), body, process.env);
  return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
}
