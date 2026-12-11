import { defineConfig, loadEnv } from 'vite';
import { handleTokenRequest } from './server/token.ts';
import { handleSpeakRequest } from './server/speak.ts';
import { handleTranslateRequest } from './server/translate.ts';
import { handleClipRequest } from './server/clip.ts';
import { handleLogRequest, handleUsageRequest } from './server/usage.ts';
import { handleRemoteGet, handleRemotePost, memoryRemoteDb, neonRemoteDb } from './server/remote.ts';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Phone remote rooms: Neon when DATABASE_URL is set, else kept in this dev server's memory.
  const remoteDb = env.DATABASE_URL ? neonRemoteDb(env.DATABASE_URL) : memoryRemoteDb();
  return {
    plugins: [
      {
        name: 'api-endpoints',
        configureServer(server) {
          // Same endpoints as the Vercel functions, for `npm run dev` on the Mac.
          server.middlewares.use('/api/token', async (req, res) => {
            const pass = req.headers['x-passcode'];
            const lane = req.headers['x-lane'];
            const model = req.headers['x-model'];
            const r = await handleTokenRequest(typeof pass === 'string' ? pass : null, typeof lane === 'string' ? lane : null, env, undefined, typeof model === 'string' ? model : null);
            res.statusCode = r.status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(r.body));
          });
          server.middlewares.use('/api/log', async (req, res) => {
            let raw = '';
            for await (const chunk of req) raw += chunk;
            const pass = req.headers['x-passcode'];
            let body: unknown = {};
            try { body = JSON.parse(raw); } catch { /* empty */ }
            const r = await handleLogRequest(typeof pass === 'string' ? pass : null, body, env);
            res.statusCode = r.status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(r.body));
          });
          server.middlewares.use('/api/usage', async (req, res) => {
            const pass = req.headers['x-passcode'];
            const days = new URL(req.url || '', 'http://x').searchParams.get('days');
            const r = await handleUsageRequest(typeof pass === 'string' ? pass : null, days, env);
            res.statusCode = r.status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(r.body));
          });
          server.middlewares.use('/api/remote', async (req, res) => {
            const pass = req.headers['x-passcode'];
            const passcode = typeof pass === 'string' ? pass : null;
            let r;
            if (req.method === 'POST') {
              let raw = '';
              for await (const chunk of req) raw += chunk;
              let body: unknown = {};
              try { body = JSON.parse(raw); } catch { /* empty */ }
              r = await handleRemotePost(passcode, body, env, () => remoteDb);
            } else {
              const ac = new AbortController();
              res.on('close', () => ac.abort());
              r = await handleRemoteGet(passcode, new URL(req.url || '', 'http://x').searchParams, env, () => remoteDb, { signal: ac.signal });
            }
            res.statusCode = r.status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(r.body));
          });
          server.middlewares.use('/api/translate', async (req, res) => {
            let raw = '';
            for await (const chunk of req) raw += chunk;
            const pass = req.headers['x-passcode'];
            let body: { text?: unknown } = {};
            try { body = JSON.parse(raw); } catch { /* empty */ }
            const r = await handleTranslateRequest(typeof pass === 'string' ? pass : null, body.text, env);
            res.statusCode = r.status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(r.body));
          });
          server.middlewares.use('/api/clip', async (req, res) => {
            let raw = '';
            for await (const chunk of req) raw += chunk;
            const pass = req.headers['x-passcode'];
            let body: unknown = {};
            try { body = JSON.parse(raw); } catch { /* empty */ }
            const r = await handleClipRequest(typeof pass === 'string' ? pass : null, body, env);
            res.statusCode = r.status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(r.body));
          });
          server.middlewares.use('/api/speak', async (req, res) => {
            if (req.method === 'GET') { res.statusCode = 204; return res.end(); }
            let raw = '';
            for await (const chunk of req) raw += chunk;
            const pass = req.headers['x-passcode'];
            let body: { text?: unknown; style?: unknown; lang?: unknown } = {};
            try { body = JSON.parse(raw); } catch { /* empty */ }
            const r = await handleSpeakRequest(typeof pass === 'string' ? pass : null, body.text, env, fetch, body.style, body.lang);
            res.statusCode = r.status;
            if ('audio' in r) {
              res.setHeader('content-type', 'audio/mpeg');
              for await (const chunk of r.audio as unknown as AsyncIterable<Uint8Array>) res.write(chunk);
              res.end();
            } else {
              res.setHeader('content-type', 'application/json');
              res.end(JSON.stringify({ error: r.error }));
            }
          });
        },
      },
    ],
  };
});
