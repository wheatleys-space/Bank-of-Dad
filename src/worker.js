// Cloudflare Workers entry point. Static files in public/ are served by Workers Static Assets;
// requests to /api/* come here. Bindings (see wrangler.jsonc): DB (D1), RECEIPTS (KV).
import { createApp, SECURITY_HEADERS } from './app.js';

// One app per Worker instance: bindings and variables only change with a new deploy (which starts new instances).
let instance;

/** KV holds receipt photos; the content type travels as metadata. */
const kvReceipts = (kv) => ({
  put: (name, bytes, type) => kv.put(name, bytes, { metadata: { type } }),
  async get(name) {
    const r = await kv.getWithMetadata(name, 'arrayBuffer');
    return r.value ? { body: r.value, type: r.metadata?.type } : null;
  },
  delete: (name) => kv.delete(name),
});

const getApp = (env) => (instance ??= createApp({ db: env.DB, receipts: kvReceipts(env.RECEIPTS), env }));

const STATIC_HEADERS = { ...SECURITY_HEADERS };
// App icons stay short-lived so a new logo reaches phones; other images and vendor files keep a week.
const longCache = (path) => path.startsWith('/vendor/') || (/\.(png|svg)$/.test(path) && !/^\/(icon|apple-touch-icon|logo)/.test(path));

/**
 * Used when deployed with scripts/deploy-direct.js: the site's files live in the SITE KV namespace
 * (key = path, metadata = { type, etag }) instead of Workers Static Assets.
 */
async function serveFromKv(request, kv) {
  const url = new URL(request.url);
  let key = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  let file = await kv.getWithMetadata(key, 'stream');
  if (!file.value && !/\.[a-z0-9]+$/i.test(key)) { // single-page app: unknown routes get index.html
    key = '/index.html';
    file = await kv.getWithMetadata(key, 'stream');
  }
  if (!file.value) return new Response('Not found', { status: 404, headers: STATIC_HEADERS });
  const etag = file.metadata?.etag ? `"${file.metadata.etag}"` : null;
  const headers = {
    ...STATIC_HEADERS,
    'Content-Type': file.metadata?.type || 'application/octet-stream',
    'Cache-Control': longCache(key) ? 'public, max-age=604800' : 'no-cache',
    ...(etag ? { ETag: etag } : {}),
  };
  if (etag && request.headers.get('if-none-match') === etag) {
    await file.value.cancel();
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === 'HEAD' ? null : file.value, { headers });
}

export default {
  fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (env.SITE && !path.startsWith('/api/') && !path.startsWith('/trip/')) return serveFromKv(request, env.SITE);
    return getApp(env).app.fetch(request, env, ctx);
  },
  scheduled: (controller, env, ctx) => ctx.waitUntil(getApp(env).scheduled(new Date(controller.scheduledTime))),
};
