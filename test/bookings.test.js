import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client, settle } from './helpers.js';

test("Dad's Taxi and Cabana bookings", async (t) => {
  const sent = [];
  const inst = makeApp(t, { pushSender: async (s, payload) => { sent.push({ to: s.endpoint, ...JSON.parse(payload) }); } });
  const dad = client(inst.app);
  const amy = client(inst.app);
  const ben = client(inst.app);
  await dad.setup({ familyName: 'F', name: 'Dad', username: 'dad', password: 'supersecret', timeZone: 'Australia/Sydney' });
  const amyId = (await dad.addMember({ role: 'child', name: 'Amy', username: 'amy', password: '1111' })).body.id;
  const benId = (await dad.addMember({ role: 'child', name: 'Ben', username: 'ben', password: '2222' })).body.id;
  await amy.login('amy', '1111');
  await ben.login('ben', '2222');
  for (const [c, n] of [[dad, 'dad'], [amy, 'amy'], [ben, 'ben']]) {
    await c.post('/api/push/subscribe', { subscription: { endpoint: `https://push.example/${n}`, keys: { p256dh: 'k', auth: 'a' } } });
  }

  // ---- Taxi ----
  let r = await amy.post('/api/taxi', { pickup_at: '2030-03-02T16:30', from_place: 'School', to_place: 'Home', return_at: '2030-03-02T18:00' });
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'pending');
  const lift = r.body;
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/dad');
  assert.equal(sent.at(-1).title, '🚕 Lift request from Amy');
  assert.match(sent.at(-1).body, /Sat,? 2 Mar, 4:30pm · School → Home \(back 6pm\)/);
  assert.equal((await amy.post('/api/taxi', { pickup_at: '2020-01-01T10:00', from_place: 'a', to_place: 'b' })).status, 400, 'past');
  assert.equal((await amy.post('/api/taxi', { pickup_at: '2030-03-02T16:30', from_place: 'a', to_place: 'b', return_at: '2030-03-02T15:00' })).status, 400);
  assert.equal((await amy.post('/api/taxi', { pickup_at: 'soon', from_place: 'a', to_place: 'b' })).status, 400);
  assert.equal((await ben.get('/api/taxi')).body.length, 0, "kids don't see each other's lifts");
  assert.equal((await amy.post(`/api/taxi/${lift.id}/decision`, { decision: 'confirm' })).status, 403);
  assert.equal((await dad.get('/api/taxi?scope=pending')).body.length, 1);

  r = await dad.post(`/api/taxi/${lift.id}/decision`, { decision: 'confirm', note: 'See you at the gate' });
  assert.equal(r.body.status, 'confirmed');
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/amy');
  assert.equal(sent.at(-1).title, '🚕 Lift confirmed by Dad');
  assert.equal((await dad.post(`/api/taxi/${lift.id}/decision`, { decision: 'decline' })).status, 400, 'already answered');
  assert.equal((await ben.post(`/api/taxi/${lift.id}/cancel`)).status, 404, "can't cancel someone else's");
  r = await amy.post(`/api/taxi/${lift.id}/cancel`);
  assert.equal(r.body.status, 'cancelled');
  await settle();
  assert.equal(sent.at(-1).title, '🚕 Lift cancelled by Amy');
  // A parent booking a lift for a kid is confirmed straight away
  r = await dad.post('/api/taxi', { child_id: benId, pickup_at: '2030-03-03T08:00', from_place: 'Home', to_place: 'Footy' });
  assert.equal(r.body.status, 'confirmed');
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/ben');

  // ---- Cabana ----
  r = await amy.post('/api/cabana', { start_date: '2030-01-03', end_date: '2030-01-05', note: 'Sleepover' });
  assert.equal(r.status, 201);
  const amyStay = r.body;
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/dad');
  assert.equal(sent.at(-1).title, '🏖️ Amy booked the Cabana');
  // Overlaps are refused, first come first served
  r = await ben.post('/api/cabana', { start_date: '2030-01-05', end_date: '2030-01-07' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Amy already has the Cabana Thu,? 3 Jan – Sat,? 5 Jan/);
  assert.equal((await ben.post('/api/cabana', { start_date: '2030-01-06', end_date: '2030-01-06' })).status, 201, 'the next day is free');
  assert.equal((await ben.post('/api/cabana', { start_date: '2020-01-06' })).status, 400, 'past');
  assert.equal((await ben.post('/api/cabana', { start_date: '2030-02-06', end_date: '2030-02-01' })).status, 400);
  assert.equal((await ben.post('/api/cabana', { start_date: '2030-02-06', user_id: amyId })).body.user_name, 'Ben', 'kids can only book for themselves');
  // Everyone sees the shared calendar
  assert.equal((await ben.get('/api/cabana')).body.length, 3);
  // Kids can't cancel other people's bookings; they can cancel their own; parents can cancel any
  assert.equal((await ben.post(`/api/cabana/${amyStay.id}/cancel`)).status, 403);
  sent.length = 0;
  assert.equal((await dad.post(`/api/cabana/${amyStay.id}/cancel`)).body.status, 'cancelled');
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/amy');
  assert.equal(sent.at(-1).title, '🏖️ Dad cancelled your Cabana booking');
  assert.equal((await ben.post('/api/cabana', { start_date: '2030-01-04', end_date: '2030-01-05' })).status, 201, 'freed days can be booked');
  // A parent can book for someone else
  r = await dad.post('/api/cabana', { start_date: '2030-04-01', end_date: '2030-04-02', user_id: amyId });
  assert.equal(r.body.user_name, 'Amy');
  await settle();
  assert.equal(sent.at(-1).title, '🏖️ Dad booked Amy into the Cabana');
  assert.equal((await amy.post(`/api/cabana/${r.body.id}/cancel`)).status, 200, 'kids can cancel bookings made for them');

  // Booking notifications can be switched off
  await ben.patch('/api/me/notifications', { bookings: false });
  sent.length = 0;
  await dad.post('/api/taxi', { child_id: benId, pickup_at: '2030-03-04T08:00', from_place: 'Home', to_place: 'School' });
  await settle();
  assert.equal(sent.length, 0);
});
