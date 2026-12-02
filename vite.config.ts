import { defineConfig, loadEnv } from 'vite';
import { handleTokenRequest } from './server/token.ts';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [
      {
        name: 'token-endpoint',
        configureServer(server) {
          // Same endpoint as the Vercel function, for `npm run dev` on the Mac.
          server.middlewares.use('/api/token', async (req, res) => {
            const pass = req.headers['x-passcode'];
            const r = await handleTokenRequest(typeof pass === 'string' ? pass : null, env);
            res.statusCode = r.status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(r.body));
          });
        },
      },
    ],
  };
});
