import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client } from './helpers.js';
import { newCredential } from '../public/kdf.js';

test('full claim → approve → pay → analytics flow', async (t) => {
  const { app } = makeApp(t);
  const dad = client(app);
  const kid = client(app);
  const other = client(app);

  assert.equal((await dad.get('/api/status')).body.needsSetup, true);
  let r = await dad.setup({ familyName: 'The Smiths', name: 'Dad', username: 'dad', password: 'supersecret', timeZone: 'Australia/Sydney' });
  assert.equal(r.status, 201);
  assert.equal(r.body.me.role, 'parent');
  assert.equal((await other.setup({ familyName: 'X', name: 'X', username: 'x', password: 'supersecret' })).status, 409);

  r = await dad.addMember({ role: 'child', name: 'Amy', username: 'amy', password: '1234' });
  assert.equal(r.status, 201);
  const amyId = r.body.id;
  r = await dad.addMember({ role: 'child', name: 'Ben', username: 'ben', password: '5678' });
  const benId = r.body.id;

  assert.equal((await kid.login('amy', 'nope')).status, 401);
  assert.equal((await kid.post('/api/login', { username: 'amy', password: '1234' })).status, 401, 'plain passwords are not accepted');
  assert.equal((await kid.login('AMY', '1234')).status, 200);
  assert.equal((await kid.addMember({ role: 'child', name: 'Z', username: 'z', password: '1234' })).status, 403);
  // The salt lookup doesn't reveal which usernames exist
  const real = (await other.post('/api/login/salt', { username: 'amy' })).body;
  const fake = (await other.post('/api/login/salt', { username: 'nobody' })).body;
  assert.equal(real.salt.length, fake.salt.length);
  assert.deepEqual(fake, (await other.post('/api/login/salt', { username: 'NOBODY' })).body, 'decoy salts are stable');

  // Kid logs claims (one with a receipt)
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const a = (await kid.post('/api/expenses', { description: 'Bus fare', amount: '2.50', category: 'Transport', spent_on: '2026-11-03', receipt: png })).body;
  const b = (await kid.post('/api/expenses', { description: 'Lunch', amount: 6, category: 'Food & snacks', spent_on: '2026-12-01' })).body;
  const c = (await kid.post('/api/expenses', { description: 'Sweets', amount: 3, category: 'Food & snacks', spent_on: '2026-12-02' })).body;
  assert.equal(a.amount, 2.5);
  assert.equal(a.status, 'pending');
  assert.ok(a.receipt_url);
  assert.equal((await kid.get(a.receipt_url)).status, 200);
  assert.equal((await kid.post('/api/expenses', { description: 'x', amount: 0 })).status, 400);
  assert.equal((await kid.post('/api/expenses', { description: 'x', amount: 1, spent_on: '2999-01-01' })).status, 400);

  // Dad logs one on Ben's behalf; Amy cannot see it
  const benClaim = (await dad.post('/api/expenses', { child_id: benId, description: 'Football boots', amount: 40, category: 'Hobbies & sport', spent_on: '2026-12-05' })).body;
  assert.equal((await kid.get(`/api/expenses/${benClaim.id}`)).status, 404);
  assert.equal((await kid.get('/api/expenses')).body.length, 3);

  // Kid can't approve
  assert.equal((await kid.post(`/api/expenses/${a.id}/decision`, { decision: 'approve' })).status, 403);

  // Dad decides: approve a, part-approve b, reject c
  assert.equal((await dad.post(`/api/expenses/${a.id}/decision`, { decision: 'approve' })).body.approved_amount, 2.5);
  assert.equal((await dad.post(`/api/expenses/${b.id}/decision`, { decision: 'approve', amount: 5, note: 'No dessert' })).body.approved_amount, 5);
  assert.equal((await dad.post(`/api/expenses/${b.id}/decision`, { decision: 'approve', amount: 50 })).status, 400);
  assert.equal((await dad.post(`/api/expenses/${c.id}/decision`, { decision: 'reject', note: 'Nice try' })).body.status, 'rejected');

  // Kid can no longer edit decided claims
  assert.equal((await kid.patch(`/api/expenses/${a.id}`, { amount: 99 })).status, 400);

  let bal = (await dad.get('/api/balances')).body.find((x) => x.child_id === amyId);
  assert.equal(bal.owed, 7.5);
  assert.equal(bal.owed_count, 2);

  // Can't pay a rejected item or another child's item
  assert.equal((await dad.post('/api/payments', { child_id: amyId, expense_ids: [a.id, c.id] })).status, 400);
  assert.equal((await dad.post('/api/payments', { child_id: amyId, expense_ids: [a.id, benClaim.id] })).status, 400);

  const pay = await dad.post('/api/payments', { child_id: amyId, expense_ids: [a.id, b.id], method: 'Bank transfer', reference: 'Dec refund' });
  assert.equal(pay.status, 201);
  assert.equal(pay.body.amount, 7.5);
  bal = (await kid.get('/api/balances')).body;
  assert.equal(bal.length, 1);
  assert.equal(bal[0].owed, 0);
  assert.equal(bal[0].paid, 7.5);
  assert.equal((await kid.get(`/api/expenses/${a.id}`)).body.status, 'paid');
  assert.equal((await dad.post(`/api/expenses/${a.id}/decision`, { decision: 'reject' })).status, 400);

  // Analytics
  let an = (await dad.get('/api/analytics')).body;
  assert.equal(an.totals.approved, 7.5);
  assert.equal(an.totals.pending, 40);
  assert.equal(an.totals.rejected, 3);
  assert.equal(an.totals.approval_rate, 2 / 3); // 2 approved of 3 decided
  assert.deepEqual(an.byMonth.map((m) => m.month), ['2026-11', '2026-12']);
  an = (await kid.get(`/api/analytics?child_id=${benId}`)).body; // child filter ignored for kids
  assert.equal(an.byChild.length, 1);
  assert.equal(an.byChild[0].name, 'Amy');

  // Undo payment returns items to approved
  assert.equal((await dad.del(`/api/payments/${pay.body.id}`)).status, 200);
  assert.equal((await kid.get(`/api/expenses/${a.id}`)).body.status, 'approved');

  // CSV export
  const csv = await dad.get('/api/export.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.body, /Football boots/);

  // Deactivated kid is logged out
  await dad.patch(`/api/members/${amyId}`, { active: false });
  assert.equal((await kid.get('/api/me')).status, 401);
  assert.equal((await dad.patch('/api/members/1', { active: false })).status, 400);

  // Non-JSON writes are refused
  assert.equal((await dad.call('POST', '/api/logout', undefined, { 'content-type': 'text/plain' })).status, 415);

  // Security headers on API and static responses
  const st = await dad.get('/api/status');
  assert.match(st.headers.get('content-security-policy'), /script-src 'self'/);
  const page = await dad.get('/');
  assert.equal(page.status, 200);
  assert.match(page.body, /<title>/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await dad.get('/api/nope')).status, 404);
});

test('login rate limit, password change and deactivation', async (t) => {
  const { app } = makeApp(t);
  const dad = client(app);
  await dad.setup({ familyName: 'F', name: 'Dad', username: 'dad', password: 'supersecret' });
  const kidId = (await dad.addMember({ role: 'child', name: 'Amy', username: 'amy', password: '1111' })).body.id;
  const kid = client(app);
  for (let i = 0; i < 10; i++) assert.equal((await kid.post('/api/login', { username: 'amy', key: 'A'.repeat(43) })).status, 401);
  assert.equal((await kid.login('amy', '1111')).status, 429, 'blocked after 10 wrong tries');
  const kid2 = client(app);
  const fromElsewhere = await kid2.call('POST', '/api/login/salt', { username: 'amy' }, { 'cf-connecting-ip': '203.0.113.9' });
  assert.equal(fromElsewhere.status, 200);

  // Parent resets the PIN; old sessions end
  assert.equal((await dad.patch(`/api/members/${kidId}`, { password: await newCredential('2222') })).status, 200);
  const kid3 = client(app);
  assert.equal((await kid3.call('POST', '/api/login', undefined)).status, 401);
  const s = (await kid3.call('POST', '/api/login/salt', { username: 'amy' }, { 'cf-connecting-ip': '198.51.100.7' })).body;
  const { deriveKey } = await import('../public/kdf.js');
  const ok = await kid3.call('POST', '/api/login', { username: 'amy', key: await deriveKey('2222', s.salt) }, { 'cf-connecting-ip': '198.51.100.7' });
  assert.equal(ok.status, 200);

  // Changing your own password needs the current one
  const cur = (await dad.post('/api/login/salt', { username: 'dad' })).body;
  const curKey = await deriveKey('supersecret', cur.salt);
  assert.equal((await dad.post('/api/me/password', { current: 'B'.repeat(43), password: await newCredential('anothersecret') })).status, 400);
  assert.equal((await dad.post('/api/me/password', { current: curKey, password: await newCredential('anothersecret') })).status, 200);
  assert.equal((await client(app).login('dad', 'anothersecret')).status, 200);
});

test('Cloudflare static headers match the app\'s security headers', async () => {
  const fs = await import('node:fs');
  const { SECURITY_HEADERS } = await import('../src/app.js');
  const file = fs.readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) assert.ok(file.includes(`  ${k}: ${v}\n`), `${k} missing or different in public/_headers`);
});

test('avatars default by name, can be changed, and show in the people list and activity', async (t) => {
  const { app } = makeApp(t);
  const api = client(app);
  await api.setup({ familyName: 'W', currency: 'AUD', name: 'Dave', username: 'dave', password: 'password123' });
  const mel = (await api.addMember({ role: 'parent', name: 'Mel', username: 'mel', password: 'password123' })).body;
  await api.addMember({ role: 'child', name: 'Lana', username: 'lana', password: '1111' });
  const izzy = (await api.addMember({ role: 'child', name: 'Izzy', username: 'izzy', password: '2222' })).body;
  await api.addMember({ role: 'child', name: 'Sam', username: 'sam', password: '3333' });
  const people = (await api.get('/api/people')).body;
  const byName = Object.fromEntries(people.map((p) => [p.name, p.avatar]));
  assert.equal(byName.Mel, 'giraffe');
  assert.equal(byName.Dave, 'elephant');
  assert.equal(byName.Lana, 'koala');
  assert.equal(byName.Izzy, 'rabbit');
  assert.ok(['fox', 'panda', 'lion', 'bear'].includes(byName.Sam));
  assert.equal((await api.get('/api/me')).body.me.avatar, 'elephant');

  // A parent changes someone's avatar; anyone changes their own; nonsense is refused.
  assert.equal((await api.patch(`/api/members/${mel.id}`, { avatar: 'panda' })).status, 200);
  assert.equal((await api.patch('/api/me', { avatar: 'lion' })).body.me.avatar, 'lion');
  assert.equal((await api.patch('/api/me', { avatar: 'dragon' })).status, 400);
  assert.equal((await api.patch('/api/me', { avatar: 'dark-long' })).body.me.avatar, 'dark-long');
  assert.equal((await api.get('/api/people')).body.find((p) => p.name === 'Mel').avatar, 'panda');
  assert.equal((await api.patch(`/api/members/${mel.id}`, { avatar: 'dark-shoulder' })).status, 200);

  // Activity: Izzy's claim shows for parents and for Izzy, not for Lana.
  await api.login('izzy', '2222');
  await api.post('/api/expenses', { description: 'Bus fare', amount: 3.5, category: 'Transport', spent_on: '2026-12-01' });
  const mine = (await api.get('/api/activity')).body;
  assert.equal(mine[0].kind, 'claim');
  assert.equal(mine[0].actor_id, izzy.id);
  await api.login('lana', '1111');
  assert.equal((await api.get('/api/activity')).body.filter((a) => a.kind === 'claim').length, 0);
  await api.login('dave', 'password123');
  assert.equal((await api.get('/api/activity')).body[0].what, 'Bus fare');
});
