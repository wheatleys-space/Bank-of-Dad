import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client, settle } from './helpers.js';

const sub = (n) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: `key${n}`, auth: `auth${n}` } });

test('push notifications for claims, decisions, payments and reminders', async (t) => {
  const sent = [];
  let failEndpoint = null;
  const inst = makeApp(t, {
    pushSender: async (s, payload) => {
      if (s.endpoint === failEndpoint) { const e = new Error('gone'); e.statusCode = 410; throw e; }
      sent.push({ endpoint: s.endpoint, ...JSON.parse(payload) });
    },
  });
  const dadC = client(inst.app);
  const amyC = client(inst.app);
  const dad = (m, u, b) => dadC.call(m, u, b);
  const amy = (m, u, b) => amyC.call(m, u, b);

  await dadC.setup({ familyName: 'Fam', name: 'Dad', username: 'dad', password: 'supersecret', currency: 'GBP', timeZone: 'UTC' });
  const amyId = (await dadC.addMember({ role: 'child', name: 'Amy', username: 'amy', password: '1111' })).body.id;
  await amyC.login('amy', '1111');

  const cfg = (await dad('GET', '/api/push/config')).body;
  assert.ok(cfg.publicKey.length > 40);
  assert.equal(cfg.devices, 0);
  assert.equal((await dad('POST', '/api/push/subscribe', { subscription: { endpoint: 'http://insecure', keys: {} } })).status, 400);
  assert.equal((await dad('POST', '/api/push/subscribe', { subscription: sub('dad') })).status, 201);
  assert.equal((await amy('POST', '/api/push/subscribe', { subscription: sub('amy') })).status, 201);
  assert.equal((await dad('GET', '/api/push/config')).body.devices, 1);

  // Test notification
  assert.equal((await amy('POST', '/api/push/test', {})).status, 200);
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
  await inst.notifier.flushAll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].endpoint, 'https://push.example/amy');
  assert.equal(sent[0].title, '2 claims approved');
  assert.match(sent[0].body, /£7\.50/);
  sent.length = 0;

  // Reminders: parent hears the total owed, kid hears what they're owed
  let r = (await dad('POST', '/api/reminders/send', {})).body;
  assert.deepEqual(r, { parents: 1, kids: 1 });
  assert.match(sent.find((x) => x.endpoint.endsWith('dad')).body, /You owe £7\.50: Amy £7\.50/);
  assert.equal(sent.find((x) => x.endpoint.endsWith('amy')).title, "You're owed £7.50");
  sent.length = 0;

  // Kid turns reminders off
  await amy('PATCH', '/api/me/notifications', { reminders: false });
  r = (await dad('POST', '/api/reminders/send', {})).body;
  assert.deepEqual(r, { parents: 1, kids: 0 });
  sent.length = 0;

  // Payment -> kid notified
  await dad('POST', '/api/payments', { child_id: amyId, expense_ids: [c1.id, c2.id], method: 'Cash' });
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "You've been paid £7.50");
  assert.match(sent[0].body, /Cash · covers 2 claims/);
  sent.length = 0;

  // Nothing outstanding -> no reminder
  assert.deepEqual((await dad('POST', '/api/reminders/send', {})).body, { parents: 0, kids: 0 });

  // Scheduled reminder fires once in its hour, on the right day
  await amy('POST', '/api/expenses', { description: 'Socks', amount: 3 });
  await settle();
  sent.length = 0;
  const f = await dad('PATCH', '/api/family', { reminders: { frequency: 'daily', hour: 18 } });
  assert.equal(f.body.reminders.frequency, 'daily');
  assert.equal((await dad('PATCH', '/api/family', { reminders: { frequency: 'hourly' } })).status, 400);
  const { notifier } = inst;
  await notifier.tick(new Date(Date.UTC(2026, 11, 21, 17, 30)));
  assert.equal(sent.length, 0, 'too early');
  await notifier.tick(new Date(Date.UTC(2026, 11, 21, 18, 5)));
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /1 claim waiting for review/);
  await notifier.tick(new Date(Date.UTC(2026, 11, 21, 18, 10)));
  assert.equal(sent.length, 1, 'only once per day');
  await dad('PATCH', '/api/family', { reminders: { frequency: 'weekly', weekday: 1 } }); // Mondays
  await notifier.tick(new Date(Date.UTC(2026, 11, 22, 18, 0))); // Tuesday
  assert.equal(sent.length, 1);
  await notifier.tick(new Date(Date.UTC(2026, 11, 28, 18, 0))); // Monday
  assert.equal(sent.length, 2);

  // Reminders follow the family's time zone: 18:00 in Sydney is 07:00 UTC
  await dad('PATCH', '/api/family', { time_zone: 'Australia/Sydney', reminders: { frequency: 'daily', hour: 18 } });
  assert.equal((await dad('PATCH', '/api/family', { time_zone: 'Mars/Olympus' })).status, 400);
  sent.length = 0;
  await notifier.tick(new Date(Date.UTC(2026, 11, 29, 18, 0)));
  assert.equal(sent.length, 0, '18:00 UTC is 5am in Sydney');
  await notifier.tick(new Date(Date.UTC(2026, 11, 30, 7, 5)));
  assert.equal(sent.length, 1);

  // A decision summary left queued (e.g. the Worker was stopped) goes out on the next scheduled run.
  // Reminders off first, so the real clock can't land in the reminder hour and add a second message.
  await dad('PATCH', '/api/family', { reminders: { frequency: 'off' } });
  const c3 = (await amy('POST', '/api/expenses', { description: 'Pens', amount: 2 })).body;
  await settle();
  sent.length = 0;
  await dad('POST', `/api/expenses/${c3.id}/decision`, { decision: 'approve' });
  await inst.scheduled(new Date(Date.now() + 120_000));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'Approved: Pens');

  // Expired subscriptions are cleaned up
  failEndpoint = 'https://push.example/dad';
  await dad('POST', '/api/reminders/send', {});
  assert.equal((await dad('GET', '/api/push/config')).body.devices, 0);
});
