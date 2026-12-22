// Fills a fresh Bank of Dad with a demo family so you can click around.
// Usage: npm run demo   (uses DATA_DIR, default ./data-demo)
//    or: SEED_URL=http://localhost:8787 node scripts/seed-demo.js   (fills a running copy, e.g. `wrangler dev`)
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createNodeApp } from '../server.js';
import { deriveKey, newCredential } from '../public/kdf.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data-demo'));
const remote = process.env.SEED_URL?.replace(/\/$/, '');
let local = null;
if (!remote) {
  fs.rmSync(dataDir, { recursive: true, force: true });
  local = createNodeApp({ dataDir, pushSender: async () => {}, log: { warn() {}, error: console.error } });
}

(async () => {
  const jar = {};
  const call = async (who, method, url, body) => {
    const r = await (remote ? fetch.bind(null, remote + url) : local.app.request.bind(local.app, `http://localhost${url}`))({
      method, headers: { 'content-type': 'application/json', ...(jar[who] ? { cookie: jar[who] } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const c = r.headers.get('set-cookie');
    if (c) jar[who] = c.split(';')[0];
    const data = await r.json();
    if (!r.ok) throw new Error(`${url}: ${data.error}`);
    return data;
  };
  const login = async (username, password) => {
    const { salt, iterations } = await call(username, 'POST', '/api/login/salt', { username });
    await call(username, 'POST', '/api/login', { username, key: await deriveKey(password, salt, iterations) });
  };
  await call('dad', 'POST', '/api/setup', {
    familyName: 'The Demo Family', name: 'Dad', username: 'dad', currency: 'AUD', timeZone: 'Australia/Sydney',
    password: await newCredential('password123'),
  });
  const kids = [['Amy', 'amy', '1111'], ['Ben', 'ben', '2222'], ['Cleo', 'cleo', '3333']];
  for (const [name, username, pw] of kids) {
    await call('dad', 'POST', '/api/members', { role: 'child', name, username, password: await newCredential(pw) });
    await login(username, pw);
  }
  const items = {
    'Food & snacks': ['Lunch with friends', 'Meal deal', 'Smoothie', 'Pizza night', 'Snacks for trip'],
    Transport: ['Bus fare', 'Train ticket', 'Bike repair', 'Taxi home'],
    School: ['Calculator', 'Exercise books', 'Art supplies', 'School trip'],
    Clothes: ['PE kit', 'Trainers', 'Winter coat', 'Socks'],
    Entertainment: ['Cinema ticket', 'Bowling', 'Concert ticket'],
    Gifts: ["Friend's birthday present", "Mum's birthday card"],
    'Hobbies & sport': ['Swimming session', 'Guitar strings', 'Football subs'],
    'Tech & games': ['Phone case', 'Game top-up', 'Headphones'],
  };
  const cats = Object.keys(items);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const now = new Date();
  const created = [];
  for (let i = 0; i < 90; i++) {
    const kid = pick(kids)[1];
    const cat = pick(cats);
    const d = new Date(now.getTime() - Math.floor(rnd() * 330) * 864e5);
    const base = { 'Clothes': 30, 'Tech & games': 18, 'School': 12, 'Entertainment': 10, 'Hobbies & sport': 9, 'Gifts': 12 }[cat] || 5;
    const amount = Math.round((base * 1.9 * (0.4 + rnd() * 1.4)) * 100) / 100;
    // A school trip to France in October: claims in euros at a fixed demo rate (no network needed).
    const abroad = d.getMonth() === 9 && rnd() < 0.6;
    const e = await call(kid, 'POST', '/api/expenses', {
      description: pick(items[cat]), category: cat, spent_on: d.toISOString().slice(0, 10),
      ...(abroad ? { amount: Math.round((amount / 1.65) * 100) / 100, currency: 'EUR', fx_rate: 1.65 } : { amount }),
    });
    created.push({ ...e, kid, age: (now - d) / 864e5 });
  }
  for (const e of created) {
    if (e.age < 10 && rnd() < 0.7) continue; // recent ones stay pending
    if (rnd() < 0.1) { await call('dad', 'POST', `/api/expenses/${e.id}/decision`, { decision: 'reject', note: 'Pocket money covers this one' }); continue; }
    const partial = rnd() < 0.08 ? Math.round(e.amount * 50) / 100 : undefined;
    await call('dad', 'POST', `/api/expenses/${e.id}/decision`, { decision: 'approve', amount: partial, note: partial ? 'Half each' : undefined });
    e.approved = true;
  }
  const byKid = {};
  for (const e of created.filter((x) => x.approved && x.age > 25)) (byKid[e.child_id] ||= []).push(e.id);
  for (const [childId, ids] of Object.entries(byKid)) {
    await call('dad', 'POST', '/api/payments', { child_id: Number(childId), expense_ids: ids, method: 'Bank transfer', reference: 'Monthly refund' });
  }
  local?.db.close();
  console.log(`Demo data written to ${remote || dataDir}`);
  console.log('Log in as dad / password123, or amy / 1111, ben / 2222, cleo / 3333');
})().catch((e) => { console.error(e); process.exit(1); });
