// Production server for the TanStack Start consoles (admin-web, merchant-web). T-OPS-010, ADR-0021.
//
// `vite build` emits dist/server/server.js (default export: a standard `{ fetch }` handler) and
// the browser assets in dist/client. This wraps them in srvx's Node server, the custom-server
// route TanStack Start's hosting guide allows (its Nitro adapter is still a release candidate):
//   - /healthz answers without touching the app (container health check);
//   - hashed assets are served from dist/client with long-lived caching;
//   - everything else goes to the app (SSR pages and server functions, i.e. the BFF);
//   - SIGTERM drains in-flight requests (forced on: srvx turns it off when CI is set).
// Run from the app directory (the one holding dist/): `node serve.mjs`.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serve } from 'srvx/node';
import { staticMiddleware } from 'srvx/static';

const root = process.cwd();
const app = (await import(pathToFileURL(resolve(root, 'dist/server/server.js')).href)).default;
if (typeof app?.fetch !== 'function') {
  throw new Error('dist/server/server.js has no fetch handler: was `vite build` run?');
}

const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? '0.0.0.0';

const server = serve({
  port,
  hostname,
  silent: true,
  gracefulShutdown: { gracefulTimeout: 15 },
  // The largest console request is a pasted service-area boundary (the API accepts 512 kB).
  maxRequestBodySize: 1024 * 1024,
  middleware: [
    (request, next) =>
      new URL(request.url).pathname === '/healthz'
        ? new Response('ok', { headers: { 'cache-control': 'no-store' } })
        : next(),
    // Vite fingerprints everything it emits into dist/client, so it never changes in place.
    staticMiddleware({ dir: resolve(root, 'dist/client'), maxAge: 31536000, immutable: true }),
  ],
  fetch: (request) => app.fetch(request),
  error: (error) => {
    console.error(JSON.stringify({ level: 'error', msg: 'request failed', error: String(error) }));
    return new Response('Internal Server Error', { status: 500 });
  },
});

await server.ready();
process.stdout.write(JSON.stringify({ level: 'info', msg: 'listening', url: server.url }) + '\n');
