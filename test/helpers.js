// Test helpers: an in-memory Bank of Dad and a cookie-keeping client that logs in the way the browser does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNodeApp } from '../server.js';
import { deriveKey, newCredential } from '../public/kdf.js';

export function makeApp(t, opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bod-test-'));
  const inst = createNodeApp({ dataDir, dbFile: ':memory:', log: { warn() {}, error() {} }, pushSender: async () => {}, ...opts });
  t.after(() => { inst.db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return inst;
}

export function client(app) {
  let cookie = '';
  async function call(method, url, body, headers = {}) {
    const res = await app.request(`http://localhost${url}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() };
  }
  const c = {
    call,
    get: (u) => call('GET', u),
    post: (u, b) => call('POST', u, b ?? {}),
    patch: (u, b) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
    put: (u, b) => call('PUT', u, b),
    del: (u) => call('DELETE', u),
    put: (u, b) => call('PUT', u, b),
    async login(username, password) {
      const { body: s } = await c.post('/api/login/salt', { username });
      return c.post('/api/login', { username, key: await deriveKey(password, s.salt, s.iterations) });
    },
    async setup(fields) {
      return c.post('/api/setup', { ...fields, password: await newCredential(fields.password) });
    },
    async addMember(fields) {
      return c.post('/api/members', { ...fields, password: await newCredential(fields.password) });
    },
  };
  return c;
}

export const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
