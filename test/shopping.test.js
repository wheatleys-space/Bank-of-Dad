import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client, settle } from './helpers.js';

test("Mum's Shopping List", async (t) => {
  const sent = [];
  const inst = makeApp(t, { pushSender: async (s, payload) => { sent.push({ to: s.endpoint, ...JSON.parse(payload) }); } });
  const dad = client(inst.app);
  const mel = client(inst.app);
  const amy = client(inst.app);
  await dad.setup({ familyName: 'F', name: 'Dad', username: 'dad', password: 'supersecret', timeZone: 'Australia/Sydney' });
  const melId = (await dad.addMember({ role: 'parent', name: 'Mel', username: 'mel', password: 'melpassword' })).body.id;
  await dad.addMember({ role: 'child', name: 'Amy', username: 'amy', password: '1111' });
  await mel.login('mel', 'melpassword');
  await amy.login('amy', '1111');
  for (const [c, n] of [[dad, 'dad'], [mel, 'mel'], [amy, 'amy']]) {
    await c.post('/api/push/subscribe', { subscription: { endpoint: `https://push.example/${n}`, keys: { p256dh: 'k', auth: 'a' } } });
  }

  // With no one chosen, the parent called Mel runs the list
  const meta = (await mel.get('/api/me')).body.me.shopping;
  assert.equal(meta.approver_name, 'Mel');
  assert.equal(meta.can_decide, true);
  assert.equal((await dad.get('/api/me')).body.me.shopping.can_decide, false);

  // A kid adds an item: it waits for Mel, and only Mel is notified
  let r = await amy.post('/api/shopping', { item: 'Tim Tams', quantity: '2 packs', note: 'Double coat please' });
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'pending');
  const timtams = r.body;
  await settle();
  assert.deepEqual(sent.map((s) => s.to), ['https://push.example/mel']);
  assert.equal(sent[0].title, '🛒 Amy added to the shopping list');
  assert.equal(sent[0].body, 'Tim Tams (2 packs) · Double coat please');
  assert.equal((await amy.post('/api/shopping', { item: 'tim tams' })).status, 409, 'no duplicates');
  assert.equal((await amy.post('/api/shopping', { item: '' })).status, 400);

  // Dad's items also wait for Mel; Dad can't decide
  r = await dad.post('/api/shopping', { item: 'Coffee beans' });
  assert.equal(r.body.status, 'pending');
  assert.equal((await dad.post(`/api/shopping/${timtams.id}/decision`, { decision: 'include' })).status, 403);
  assert.equal((await amy.post(`/api/shopping/${timtams.id}/decision`, { decision: 'include' })).status, 403);

  // Mel's own items go straight on the list
  r = await mel.post('/api/shopping', { item: 'Milk', quantity: '2L' });
  assert.equal(r.body.status, 'included');
  const milk = r.body;

  // Mel decides; the person who added it hears back
  sent.length = 0;
  r = await mel.post(`/api/shopping/${timtams.id}/decision`, { decision: 'decline', note: 'Still some in the pantry' });
  assert.equal(r.body.status, 'declined');
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/amy');
  assert.equal(sent.at(-1).title, '🛒 Not this time: Tim Tams');
  assert.equal(sent.at(-1).body, 'Still some in the pantry');
  r = await mel.post(`/api/shopping/${timtams.id}/decision`, { decision: 'include' });
  assert.equal(r.body.status, 'included', 'Mel can change her mind');
  await settle();
  assert.equal(sent.at(-1).title, '🛒 Mel added Tim Tams to the shop');

  // Everyone sees the same list
  const list = (await amy.get('/api/shopping')).body;
  assert.deepEqual(list.map((i) => [i.item, i.status]).sort(), [['Coffee beans', 'pending'], ['Milk', 'included'], ['Tim Tams', 'included']].sort());
  assert.equal(list.length, 3);
  assert.equal(list[0].status, 'pending');

  // Ticking off and clearing (parents)
  assert.equal((await amy.post(`/api/shopping/${milk.id}/bought`)).status, 403);
  assert.equal((await dad.post(`/api/shopping/${milk.id}/bought`)).body.status, 'bought');
  assert.equal((await dad.post(`/api/shopping/${milk.id}/bought`, { bought: false })).body.status, 'included');
  await mel.post(`/api/shopping/${milk.id}/bought`);
  assert.equal((await mel.post('/api/shopping/clear-bought')).body.removed, 1);

  // Removing: kids only their own waiting items; parents anything
  const choc = (await amy.post('/api/shopping', { item: 'Hot chocolate' })).body;
  const coffee = list.find((i) => i.item === 'Coffee beans');
  assert.equal((await amy.del(`/api/shopping/${coffee.id}`)).status, 403);
  assert.equal((await amy.del(`/api/shopping/${timtams.id}`)).status, 403, 'not once Mel has decided');
  assert.equal((await amy.del(`/api/shopping/${choc.id}`)).status, 200);
  assert.equal((await dad.del(`/api/shopping/${coffee.id}`)).status, 200);

  // The family can choose who runs the list
  assert.equal((await dad.patch('/api/family', { shopping_approver_id: (await dad.get('/api/family')).body.members.find((m) => m.username === 'amy').id })).status, 400, 'must be a parent');
  await dad.patch('/api/family', { shopping_approver_id: (await dad.get('/api/family')).body.members.find((m) => m.username === 'dad').id });
  assert.equal((await dad.get('/api/me')).body.me.shopping.approver_name, 'Dad');
  assert.equal((await mel.get('/api/me')).body.me.shopping.can_decide, false);
  await dad.patch('/api/family', { shopping_approver_id: melId });
  assert.equal((await mel.get('/api/me')).body.me.shopping.can_decide, true);
});
