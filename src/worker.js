// Cloudflare Workers entry point. Static files in public/ are served by Workers Static Assets;
// requests to /api/* come here. Bindings (see wrangler.jsonc): DB (D1), RECEIPTS (KV).
import { createApp } from './app.js';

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

export default {
  fetch: (request, env, ctx) => getApp(env).app.fetch(request, env, ctx),
  scheduled: (controller, env, ctx) => ctx.waitUntil(getApp(env).scheduled(new Date(controller.scheduledTime))),
};
