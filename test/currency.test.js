'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

function client(base) {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
  };
}

test('AUD home currency, foreign claims converted at the day\'s rate, last currency remembered', async (t) => {
  const calls = [];
  let down = false;
  const RATES = { EUR: 1.65, JPY: 0.0105, GBP: 1.95 };
  const app = createApp({
    dbFile: ':memory:', log: { warn() {}, error() {} },
    pushSender: async () => {},
    fxFetcher: async (from, to, date) => {
      calls.push(`${from}>${to}@${date}`);
      if (down) throw new Error('offline');
      // Weekend dates get the previous Friday's rate, like the real ECB data.
      return { rate: RATES[from], date: date === '2026-12-13' ? '2026-12-11' : date };
    },
  });
  const server = app.listen(0);
  t.after(async () => { server.close(); await app.locals.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const dad = client(base);
  const kid = client(base);

  const status = (await dad('GET', '/api/status')).body;
  assert.equal(status.defaultCurrency, 'AUD');
  assert.ok(status.currencies.includes('EUR') && status.currencies.includes('JPY'));
  const setup = await dad('POST', '/api/setup', { familyName: 'Fam', name: 'Dad', username: 'dad', password: 'supersecret' });
  assert.equal(setup.body.me.family.currency, 'AUD', 'AUD is the starting currency');
  const kidId = (await dad('POST', '/api/members', { role: 'child', name: 'Amy', username: 'amy', password: '1111' })).body.id;
  await kid('POST', '/api/login', { username: 'amy', password: '1111' });
  assert.equal((await kid('GET', '/api/me')).body.me.last_currency, 'AUD');

  // Home-currency claim: no conversion, no rate lookup
  const local = (await kid('POST', '/api/expenses', { description: 'Bus', amount: 4, spent_on: '2026-12-01' })).body;
  assert.equal(local.currency, 'AUD');
  assert.equal(local.amount, 4);
  assert.equal(local.fx_rate, 1);
  assert.equal(calls.length, 0);

  // Euro claim on a Sunday: uses Friday's ECB rate
  const eur = (await kid('POST', '/api/expenses', { description: 'Crêpe', amount: '5.00', currency: 'EUR', spent_on: '2026-12-13' })).body;
  assert.equal(eur.currency, 'EUR');
  assert.equal(eur.original_amount, 5);
  assert.equal(eur.amount, 8.25);
  assert.equal(eur.fx_rate, 1.65);
  assert.equal(eur.fx_date, '2026-12-11');
  assert.equal(eur.fx_source, 'auto');
  assert.equal((await kid('GET', '/api/me')).body.me.last_currency, 'EUR', 'remembers last currency used');

  // Same day again: cached, no second lookup
  await kid('POST', '/api/expenses', { description: 'Museum', amount: 10, currency: 'EUR', spent_on: '2026-12-13' });
  assert.equal(calls.length, 1);

  // Rates endpoint for the form preview
  const preview = (await kid('GET', '/api/fx?from=JPY&date=2026-12-10')).body;
  assert.deepEqual([preview.from, preview.to, preview.rate], ['JPY', 'AUD', 0.0105]);

  // Yen (no decimals)
  const yen = (await kid('POST', '/api/expenses', { description: 'Ramen', amount: 1500, currency: 'JPY', spent_on: '2026-12-10' })).body;
  assert.equal(yen.amount, 15.75);

  // Service down: helpful error, then a manual rate works
  down = true;
  const fail = await kid('POST', '/api/expenses', { description: 'Tea', amount: 3, currency: 'GBP', spent_on: '2026-12-09' });
  assert.equal(fail.status, 503);
  assert.match(fail.body.error, /Enter the rate yourself/);
  const manual = (await kid('POST', '/api/expenses', { description: 'Tea', amount: 3, currency: 'GBP', spent_on: '2026-12-09', fx_rate: '2' })).body;
  assert.equal(manual.amount, 6);
  assert.equal(manual.fx_source, 'manual');
  assert.equal((await kid('POST', '/api/expenses', { description: 'x', amount: 3, currency: 'GBP', fx_rate: '-1' })).status, 400);
  assert.equal((await kid('POST', '/api/expenses', { description: 'x', amount: 3, currency: 'XYZ' })).status, 400);
  down = false;

  // Editing the amount keeps the stored rate (no new lookup); a manual rate sticks
  const before = calls.length;
  let edited = (await kid('PATCH', `/api/expenses/${eur.id}`, { amount: 6 })).body;
  assert.equal(edited.amount, 9.9);
  assert.equal(calls.length, before);
  edited = (await kid('PATCH', `/api/expenses/${manual.id}`, { amount: 4 })).body;
  assert.equal(edited.amount, 8);
  assert.equal(edited.fx_source, 'manual');
  // Switching to the home currency drops the conversion
  edited = (await kid('PATCH', `/api/expenses/${manual.id}`, { currency: 'AUD' })).body;
  assert.deepEqual([edited.amount, edited.fx_rate, edited.currency], [4, 1, 'AUD']);

  // Parent overrides the rate on an approved claim; approved amount is clamped to the new total
  await dad('POST', `/api/expenses/${eur.id}/decision`, { decision: 'approve' });
  edited = (await dad('PATCH', `/api/expenses/${eur.id}`, { fx_rate: 1.5 })).body;
  assert.deepEqual([edited.amount, edited.approved_amount, edited.fx_source], [9, 9, 'manual']);

  // Payments and balances are in AUD
  const pay = (await dad('POST', '/api/payments', { child_id: kidId, expense_ids: [eur.id] })).body;
  assert.equal(pay.amount, 9);

  // CSV shows both currencies
  const csv = (await dad('GET', '/api/export.csv')).body;
  assert.match(csv, /Claimed \(AUD\)/);
  assert.match(csv, /Crêpe,Food & snacks|Crêpe,Other/);
  assert.match(csv, /,EUR,6\.00,1\.5,/);

  // Home currency is locked once claims exist
  const lock = await dad('PATCH', '/api/family', { currency: 'GBP' });
  assert.equal(lock.status, 400);
  assert.match(lock.body.error, /can't be changed once there are claims/);
  assert.equal((await dad('GET', '/api/family')).body.has_claims, true);
});

test('home currency can still be changed before any claims exist', async (t) => {
  const app = createApp({ dbFile: ':memory:', pushSender: async () => {} });
  const server = app.listen(0);
  t.after(async () => { server.close(); await app.locals.close(); });
  const dad = client(`http://127.0.0.1:${server.address().port}`);
  await dad('POST', '/api/setup', { familyName: 'Fam', name: 'Dad', username: 'dad', password: 'supersecret' });
  const r = await dad('PATCH', '/api/family', { currency: 'NZD' });
  assert.equal(r.status, 200);
  assert.equal(r.body.currency, 'NZD');
});
