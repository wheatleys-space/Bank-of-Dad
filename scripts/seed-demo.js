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
    familyName: 'The Demo Family', name: 'Dave', username: 'dad', currency: 'AUD', timeZone: 'Australia/Sydney',
    password: await newCredential('password123'),
  });
  const kids = [['Lana', 'lana', '1111'], ['Izzy', 'izzy', '2222'], ['Sam', 'sam', '3333']];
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
  // Bookings: a few lifts for Dad's Taxi and some Cabana stays.
  const day = (n) => { const d = new Date(now.getTime() + n * 864e5); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
  const lift = async (kid, n, time, from, to, extra = {}) => call(kid, 'POST', '/api/taxi', { pickup_at: `${day(n)}T${time}`, from_place: from, to_place: to, ...extra });
  const l1 = await lift('lana', 1, '16:30', 'School', 'Netball practice', { return_at: `${day(1)}T18:00` });
  await lift('izzy', 2, '19:00', 'Home', "Josh's house", { notes: 'Sleepover, back tomorrow' });
  const l3 = await lift('sam', 3, '09:15', 'Home', 'Swimming pool');
  await call('izzy', 'POST', '/api/taxi', { asap: true, from_place: 'Train station', to_place: 'Home', notes: 'Missed the bus' });
  await call('dad', 'POST', `/api/taxi/${l1.id}/decision`, { decision: 'confirm', note: "I'll be at the side gate" });
  await call('dad', 'POST', `/api/taxi/${l3.id}/decision`, { decision: 'decline', note: 'Mum can take you this time' });
  await call('lana', 'POST', '/api/cabana', { start_date: day(4), end_date: day(6), note: 'Sleepover with Mia', late_checkout: '11:00' });
  await call('izzy', 'POST', '/api/cabana', { start_date: day(9), end_date: day(9), note: 'Gaming day' });
  await call('sam', 'POST', '/api/cabana', { start_date: day(13), end_date: day(16), note: 'Cousins visiting' });

  // Mum's Shopping List: Mel runs it.
  await call('dad', 'POST', '/api/members', { role: 'parent', name: 'Mel', username: 'mel', password: await newCredential('password123') });
  await login('mel', 'password123');
  for (const n of [7, 10]) await call('mel', 'POST', '/api/cabana', { start_date: day(n), end_date: day(n), note: 'Trainer', morning_only: true });
  const shop = async (who, item, extra = {}) => call(who, 'POST', '/api/shopping', { item, ...extra });
  await shop('mel', 'Milk', { quantity: '2L' });
  await shop('mel', 'Bread');
  const cereal = await shop('lana', 'Coco Pops', { note: 'The big box' });
  await shop('izzy', 'Muesli bars', { quantity: '2 boxes', note: 'For school lunches' });
  await shop('dad', 'Coffee beans');
  const lollies = await shop('sam', 'Lollies');
  await shop('sam', 'Shampoo', { note: 'The green one' });
  await call('mel', 'POST', `/api/shopping/${cereal.id}/decision`, { decision: 'include' });
  await call('mel', 'POST', `/api/shopping/${lollies.id}/decision`, { decision: 'decline', note: 'Maybe on the weekend' });
  await call('mel', 'PUT', '/api/shopping/schedule', { delivery: day(4), delivery_time: '10:30' });

  local?.db.close();
  console.log(`Demo data written to ${remote || dataDir}`);
  console.log('Log in as dad or mel / password123, or lana / 1111, izzy / 2222, sam / 3333');
})().catch((e) => { console.error(e); process.exit(1); });
