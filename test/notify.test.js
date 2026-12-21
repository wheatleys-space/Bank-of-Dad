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
    return { status: res.status, body: await res.json() };
  };
}
const sub = (n) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: `key${n}`, auth: `auth${n}` } });

test('push notifications for claims, decisions, payments and reminders', async (t) => {
  const sent = [];
  let failEndpoint = null;
  const app = createApp({
    dbFile: ':memory:',
    log: { warn() {}, error() {} },
    pushSender: async (s, payload) => {
      if (s.endpoint === failEndpoint) { const e = new Error('gone'); e.statusCode = 410; throw e; }
      sent.push({ endpoint: s.endpoint, ...JSON.parse(payload) });
    },
  });
  const server = app.listen(0);
  t.after(async () => { server.close(); await app.locals.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const dad = client(base);
  const amy = client(base);
  const settle = () => new Promise((r) => setTimeout(r, 30));

  await dad('POST', '/api/setup', { familyName: 'Fam', name: 'Dad', username: 'dad', password: 'supersecret', currency: 'GBP' });
  const amyId = (await dad('POST', '/api/members', { role: 'child', name: 'Amy', username: 'amy', password: '1111' })).body.id;
  await amy('POST', '/api/login', { username: 'amy', password: '1111' });

  const cfg = (await dad('GET', '/api/push/config')).body;
  assert.ok(cfg.publicKey.length > 40);
  assert.equal(cfg.devices, 0);
  assert.equal((await dad('POST', '/api/push/subscribe', { subscription: { endpoint: 'http://insecure', keys: {} } })).status, 400);
  assert.equal((await dad('POST', '/api/push/subscribe', { subscription: sub('dad') })).status, 201);
  assert.equal((await amy('POST', '/api/push/subscribe', { subscription: sub('amy') })).status, 201);
  assert.equal((await dad('GET', '/api/push/config')).body.devices, 1);

  // Test notification
  assert.equal((await amy('POST', '/api/push/test')).status, 200);
  assert.equal(sent.at(-1).endpoint, 'https://push.example/amy');
  sent.length = 0;

  // Kid claims -> parent notified
  const c1 = (await amy('POST', '/api/expenses', { description: 'Bus fare', amount: 2.5, category: 'Transport' })).body;
  const c2 = (await amy('POST', '/api/expenses', { description: 'Lunch', amount: 6, category: 'Food & snacks' })).body;
  await settle();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].endpoint, 'https://push.example/dad');
  assert.equal(sent[0].title, 'New claim from Amy');
  assert.equal(sent[0].body, '£2.50 · Bus fare');
  assert.equal(sent[1].badge, 2);
  sent.length = 0;

  // Two quick decisions -> one summary to the kid (debounced)
  await dad('POST', `/api/expenses/${c1.id}/decision`, { decision: 'approve' });
  await dad('POST', `/api/expenses/${c2.id}/decision`, { decision: 'approve', amount: 5, note: 'No pudding' });
  assert.equal(sent.length, 0);
  await app.locals.notifier.flushAll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].endpoint, 'https://push.example/amy');
  assert.equal(sent[0].title, '✔ 2 claims approved');
  assert.match(sent[0].body, /£7\.50/);
  sent.length = 0;

  // Reminders: parent hears the total owed, kid hears what they're owed
  let r = (await dad('POST', '/api/reminders/send')).body;
  assert.deepEqual(r, { parents: 1, kids: 1 });
  assert.match(sent.find((x) => x.endpoint.endsWith('dad')).body, /You owe £7\.50: Amy £7\.50/);
  assert.equal(sent.find((x) => x.endpoint.endsWith('amy')).title, "You're owed £7.50");
  sent.length = 0;

  // Kid turns reminders off
  await amy('PATCH', '/api/me/notifications', { reminders: false });
  r = (await dad('POST', '/api/reminders/send')).body;
  assert.deepEqual(r, { parents: 1, kids: 0 });
  sent.length = 0;

  // Payment -> kid notified
  await dad('POST', '/api/payments', { child_id: amyId, expense_ids: [c1.id, c2.id], method: 'Cash' });
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "💷 You've been paid £7.50");
  assert.match(sent[0].body, /Cash · covers 2 claims/);
  sent.length = 0;

  // Nothing outstanding -> no reminder
  assert.deepEqual((await dad('POST', '/api/reminders/send')).body, { parents: 0, kids: 0 });

  // Scheduled reminder fires once in its hour, on the right day
  await amy('POST', '/api/expenses', { description: 'Socks', amount: 3 });
  await settle();
  sent.length = 0;
  const f = await dad('PATCH', '/api/family', { reminders: { frequency: 'daily', hour: 18 } });
  assert.equal(f.body.reminders.frequency, 'daily');
  assert.equal((await dad('PATCH', '/api/family', { reminders: { frequency: 'hourly' } })).status, 400);
  const notifier = app.locals.notifier;
  await notifier.tick(new Date(2026, 11, 21, 17, 30));
  assert.equal(sent.length, 0, 'too early');
  await notifier.tick(new Date(2026, 11, 21, 18, 5));
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /1 claim waiting for review/);
  await notifier.tick(new Date(2026, 11, 21, 18, 10));
  assert.equal(sent.length, 1, 'only once per day');
  await dad('PATCH', '/api/family', { reminders: { frequency: 'weekly', weekday: 1 } }); // Mondays
  await notifier.tick(new Date(2026, 11, 22, 18, 0)); // Tuesday
  assert.equal(sent.length, 1);
  await notifier.tick(new Date(2026, 11, 28, 18, 0)); // Monday
  assert.equal(sent.length, 2);

  // Expired subscriptions are cleaned up
  failEndpoint = 'https://push.example/dad';
  await dad('POST', '/api/reminders/send');
  assert.equal((await dad('GET', '/api/push/config')).body.devices, 0);
});
