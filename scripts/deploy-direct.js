// Deploy straight from this machine using only the Cloudflare API token, without Workers Static Assets
// (whose upload step needs its own short-lived key). The site's files go into a KV namespace that the
// Worker serves (see serveFromKv in src/worker.js). Creates the D1 database and KV namespaces if missing.
//
//   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node scripts/deploy-direct.js
//
// The usual route (Cloudflare "Import a repository", or `npx wrangler deploy`) doesn't need this.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
if (!token || !account) throw new Error('Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID');
const API = `https://api.cloudflare.com/client/v4/accounts/${account}`;

async function cf(method, url, body, headers = { 'content-type': 'application/json' }) {
  const res = await fetch(API + url, { method, headers: { authorization: `Bearer ${token}`, ...headers }, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) throw new Error(`${method} ${url}: ${res.status} ${JSON.stringify(data.errors || data)}`);
  return data.result;
}

async function ensureD1(name) {
  const found = (await cf('GET', `/d1/database?name=${name}`)).find((d) => d.name === name);
  return found?.uuid || (await cf('POST', '/d1/database', JSON.stringify({ name }))).uuid;
}
async function ensureKv(title) {
  const all = await cf('GET', '/storage/kv/namespaces?per_page=100');
  return all.find((n) => n.title === title)?.id || (await cf('POST', '/storage/kv/namespaces', JSON.stringify({ title }))).id;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.gz': 'application/gzip',
  '.json': 'application/json',
};
function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return listFiles(full, base);
    return d.name.startsWith('_') ? [] : [`/${path.relative(base, full).split(path.sep).join('/')}`];
  });
}

execFileSync(process.execPath, [path.join(root, 'scripts', 'vendor.js')], { stdio: 'inherit' });
const db = await ensureD1('bank-of-dad');
const receipts = await ensureKv('bank-of-dad-receipts');
const site = await ensureKv('bank-of-dad-site');
console.log('Database and storage ready.');

// Upload the site's files (skipping ones that haven't changed).
const pub = path.join(root, 'public');
const existing = new Map();
let cursor = '';
do {
  const res = await fetch(`${API}/storage/kv/namespaces/${site}/keys?limit=1000${cursor ? `&cursor=${cursor}` : ''}`, { headers: { authorization: `Bearer ${token}` } });
  const data = await res.json();
  for (const k of data.result || []) existing.set(k.name, k.metadata?.etag);
  cursor = data.result_info?.cursor || '';
} while (cursor);
const files = listFiles(pub);
let uploaded = 0;
for (const key of files) {
  const bytes = fs.readFileSync(path.join(pub, key));
  const etag = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  if (existing.get(key) === etag) continue;
  const form = new FormData();
  form.set('value', new Blob([bytes]));
  form.set('metadata', JSON.stringify({ type: TYPES[path.extname(key)] || 'application/octet-stream', etag }));
  await cf('PUT', `/storage/kv/namespaces/${site}/values/${encodeURIComponent(key)}`, form, {});
  uploaded++;
}
const stale = [...existing.keys()].filter((k) => !files.includes(k));
if (stale.length) await cf('POST', `/storage/kv/namespaces/${site}/bulk/delete`, JSON.stringify(stale));
console.log(`Site files: ${uploaded} uploaded, ${files.length - uploaded} unchanged, ${stale.length} removed.`);

// Deploy the Worker with a generated config: same as wrangler.jsonc, minus static assets, plus the IDs.
const base = JSON.parse(fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
delete base.assets;
delete base.build;
delete base.$schema;
const config = {
  ...base,
  main: path.join(root, 'src', 'worker.js'),
  workers_dev: true,
  preview_urls: false,
  d1_databases: [{ binding: 'DB', database_name: 'bank-of-dad', database_id: db }],
  kv_namespaces: [{ binding: 'RECEIPTS', id: receipts }, { binding: 'SITE', id: site }],
};
const cfgDir = path.join(root, '.wrangler');
fs.mkdirSync(cfgDir, { recursive: true });
const cfgFile = path.join(cfgDir, 'deploy-direct.json');
fs.writeFileSync(cfgFile, JSON.stringify(config, null, 2));
execFileSync('npx', ['wrangler', 'deploy', '--config', cfgFile], { stdio: 'inherit', cwd: root, env: { ...process.env, CI: 'true' } });
