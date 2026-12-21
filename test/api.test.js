'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

function client(base) {
  let cookie = '';
  async function call(method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
  }
  return {
    get: (u) => call('GET', u), post: (u, b) => call('POST', u, b ?? {}),
    patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u),
  };
}

test('full claim → approve → pay → analytics flow', async (t) => {
  const app = createApp({ dbFile: ':memory:' });
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const dad = client(base);
  const kid = client(base);
  const other = client(base);

  assert.equal((await dad.get('/api/status')).body.needsSetup, true);
  let r = await dad.post('/api/setup', { familyName: 'The Smiths', name: 'Dad', username: 'dad', password: 'supersecret' });
  assert.equal(r.status, 201);
  assert.equal(r.body.me.role, 'parent');
  assert.equal((await other.post('/api/setup', { familyName: 'X', name: 'X', username: 'x', password: 'supersecret' })).status, 409);

  r = await dad.post('/api/members', { role: 'child', name: 'Amy', username: 'amy', password: '1234' });
  assert.equal(r.status, 201);
  const amyId = r.body.id;
  r = await dad.post('/api/members', { role: 'child', name: 'Ben', username: 'ben', password: '5678' });
  const benId = r.body.id;

  assert.equal((await kid.post('/api/login', { username: 'amy', password: 'nope' })).status, 401);
  assert.equal((await kid.post('/api/login', { username: 'AMY', password: '1234' })).status, 200);
  assert.equal((await kid.post('/api/members', { role: 'child', name: 'Z', username: 'z', password: '1234' })).status, 403);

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
  const res = await fetch(`${base}/api/logout`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' });
  assert.equal(res.status, 415);
});
