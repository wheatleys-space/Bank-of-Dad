import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client, settle } from './helpers.js';

test('Shopping list order-by and delivery dates', async (t) => {
  const sent = [];
  // Sydney time: 1 March 2030, 11am
  let clock = Date.parse('2030-03-01T00:00:00Z');
  const inst = makeApp(t, { now: () => clock, pushSender: async (s, p) => { sent.push({ to: s.endpoint, ...JSON.parse(p) }); } });
  const dad = client(inst.app);
  const mel = client(inst.app);
  const amy = client(inst.app);
  await dad.setup({ familyName: 'F', name: 'Dad', username: 'dad', password: 'supersecret', timeZone: 'Australia/Sydney' });
  await dad.addMember({ role: 'parent', name: 'Mel', username: 'mel', password: 'melpassword' });
  await dad.addMember({ role: 'child', name: 'Amy', username: 'amy', password: '1111' });
  await mel.login('mel', 'melpassword');
  await amy.login('amy', '1111');
  await amy.post('/api/push/subscribe', { subscription: { endpoint: 'https://push.example/amy', keys: { p256dh: 'k', auth: 'a' } } });

  // Only Mel sets the dates; they're checked
  assert.equal((await dad.put('/api/shopping/schedule', { order_by: '2030-03-03', delivery: '2030-03-05' })).status, 403);
  assert.equal((await mel.put('/api/shopping/schedule', { order_by: '2030-03-06', delivery: '2030-03-05' })).status, 400);
  assert.equal((await mel.put('/api/shopping/schedule', { order_by: '2030-02-20', delivery: '2030-02-25' })).status, 400, 'past delivery');
  let r = await mel.put('/api/shopping/schedule', { order_by: '2030-03-03', delivery: '2030-03-05' });
  assert.deepEqual(r.body, { order_by: '2030-03-03', delivery: '2030-03-05', delivery_time: null });
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/amy');
  assert.match(sent.at(-1).title, /Shopping arrives Tue,? 5 Mar$/);
  assert.match(sent.at(-1).body, /Add anything you need by Sun,? 3 Mar/);
  // Mum can pick just the delivery day and time, with no order-by date.
  r = await mel.put('/api/shopping/schedule', { delivery: '2030-03-05', delivery_time: '10:30' });
  assert.deepEqual(r.body, { order_by: null, delivery: '2030-03-05', delivery_time: '10:30' });
  await settle();
  assert.match(sent.at(-1).title, /Shopping arrives Tue,? 5 Mar, 10:30\s?am/);
  assert.equal((await mel.put('/api/shopping/schedule', { delivery: '2030-03-05', delivery_time: '25:00' })).status, 400);
  assert.equal((await amy.get('/api/me')).body.me.shopping.delivery_time, '10:30');
  r = await mel.put('/api/shopping/schedule', { order_by: '2030-03-03', delivery: '2030-03-05' });
  const s = (await amy.get('/api/me')).body.me.shopping;
  assert.equal(s.order_by, '2030-03-03');
  assert.equal(s.delivery, '2030-03-05');
  assert.equal(s.delivered, false);

  // Items on the list before the order-by date
  await mel.post('/api/shopping', { item: 'Milk' });
  const cereal = (await amy.post('/api/shopping', { item: 'Cereal' })).body;
  await mel.post(`/api/shopping/${cereal.id}/decision`, { decision: 'include' });
  const waiting = (await amy.post('/api/shopping', { item: 'Lollies' })).body;

  // After the order-by date, new items are for the next order
  clock = Date.parse('2030-03-03T23:00:00Z'); // Mon 4 March, 10am Sydney
  await mel.post('/api/shopping', { item: 'Bread' });

  // Delivery day itself: nothing moves yet
  clock = Date.parse('2030-03-05T02:00:00Z');
  let list = (await amy.get('/api/shopping')).body;
  assert.equal(list.filter((i) => i.status === 'delivered').length, 0);

  // The day after delivery: items on the list by the order-by date are delivered
  clock = Date.parse('2030-03-05T22:00:00Z'); // Wed 6 March, 9am Sydney
  list = (await amy.get('/api/shopping')).body;
  const by = Object.fromEntries(list.map((i) => [i.item, i]));
  assert.equal(by.Milk.status, 'delivered');
  assert.equal(by.Milk.delivered_on, '2030-03-05');
  assert.equal(by.Cereal.status, 'delivered');
  assert.equal(by.Bread.status, 'included', 'added after the order-by date');
  assert.equal(by.Lollies.status, 'pending');
  assert.equal((await amy.get('/api/me')).body.me.shopping.delivered, true);
  // Delivered items can be added again and can't be ticked or decided
  assert.equal((await amy.post('/api/shopping', { item: 'Milk' })).status, 201);
  assert.equal((await dad.post(`/api/shopping/${by.Cereal.id}/bought`)).status, 400);
  assert.equal((await mel.post(`/api/shopping/${by.Cereal.id}/decision`, { decision: 'decline' })).status, 400);
  // Items Mel accepts now are for the next order
  await mel.post(`/api/shopping/${waiting.id}/decision`, { decision: 'include' });

  // Next order: only items on the list by then are delivered
  await mel.put('/api/shopping/schedule', { order_by: '2030-03-10', delivery: '2030-03-12' });
  assert.equal((await amy.get('/api/me')).body.me.shopping.delivered, false);
  clock = Date.parse('2030-03-12T22:00:00Z');
  list = (await amy.get('/api/shopping')).body;
  assert.deepEqual(list.filter((i) => i.delivered_on === '2030-03-12').map((i) => i.item).sort(), ['Bread', 'Lollies']);
  assert.equal(list.find((i) => i.item === 'Milk' && !i.delivered_on).status, 'pending', "Amy's new Milk still waits for Mel");

  // Delivered items drop off after two weeks, or a parent clears them
  clock = Date.parse('2030-03-25T22:00:00Z');
  list = (await amy.get('/api/shopping')).body;
  assert.equal(list.filter((i) => i.delivered_on === '2030-03-05').length, 0);
  assert.equal((await amy.post('/api/shopping/clear-delivered')).status, 403);
  assert.ok((await dad.post('/api/shopping/clear-delivered')).body.removed >= 2);
  // Dates can be cleared
  assert.deepEqual((await mel.put('/api/shopping/schedule', {})).body, { order_by: null, delivery: null, delivery_time: null });
});
