import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnv, type Plugin } from 'vite';
import type { Env } from './config.js';
import { createJarvis } from './handlers.js';
import { clientInfo, sendWebResponse, toWebRequest } from './node.js';

/**
 * Serves /api/jarvis/* from the Vite dev and preview servers. Keys are read server-side from the
 * env files (all names, not only VITE_ ones) and never reach the browser bundle.
 */
export function jarvisApi(): Plugin {
  let mode = 'development';
  let envDir = process.cwd();
  let cached: { at: number; env: Env } | null = null;
  // Re-read the env files every few seconds so a new or edited .env.local applies without a restart.
  const env = (): Env => {
    if (!cached || Date.now() - cached.at > 3000) cached = { at: Date.now(), env: loadEnv(mode, envDir, '') };
    return cached.env;
  };
  const jarvis = createJarvis({ env, exposeCost: true });

  const middleware = (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
    if (!req.url?.startsWith('/api/jarvis/')) return next();
    toWebRequest(req)
      .then(request => jarvis.handle(request, clientInfo(req)))
      .then(response => sendWebResponse(res, response))
      .catch((err: { status?: number }) => {
        if (res.headersSent) return void res.end();
        res.statusCode = err?.status === 413 ? 413 : 500;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: res.statusCode === 413 ? 'Body too large.' : 'Server error.' }));
      });
  };

  return {
    name: 'sveaflow-jarvis-api',
    configResolved(config) {
      mode = config.mode;
      if (typeof config.envDir === 'string') envDir = config.envDir;
    },
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
