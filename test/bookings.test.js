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
  assert.equal(sent.at(-1).title, 'Lift request from Amy');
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
  assert.equal(sent.at(-1).title, 'Lift confirmed by Dad');
  assert.equal((await dad.post(`/api/taxi/${lift.id}/decision`, { decision: 'decline' })).status, 400, 'already answered');
  assert.equal((await ben.post(`/api/taxi/${lift.id}/cancel`)).status, 404, "can't cancel someone else's");
  r = await amy.post(`/api/taxi/${lift.id}/cancel`);
  assert.equal(r.body.status, 'cancelled');
  await settle();
  assert.equal(sent.at(-1).title, 'Lift cancelled by Amy');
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
  assert.equal(sent.at(-1).title, 'Amy booked the Cabana');
  // Overlaps are refused, first come first served
  r = await ben.post('/api/cabana', { start_date: '2030-01-05', end_date: '2030-01-07' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Amy already has the Cabana Thu,? 3 Jan 6pm → Sun,? 6 Jan 8am/);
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
  assert.equal(sent.at(-1).title, 'Dad cancelled your Cabana booking');
  assert.equal((await ben.post('/api/cabana', { start_date: '2030-01-04', end_date: '2030-01-05' })).status, 201, 'freed days can be booked');
  // A parent can book for someone else
  r = await dad.post('/api/cabana', { start_date: '2030-04-01', end_date: '2030-04-02', user_id: amyId });
  assert.equal(r.body.user_name, 'Amy');
  await settle();
  assert.equal(sent.at(-1).title, 'Dad booked Amy into the Cabana');
  assert.equal((await amy.post(`/api/cabana/${r.body.id}/cancel`)).status, 200, 'kids can cancel bookings made for them');

  // ---- Nights, check-in/out times and late checkout ----
  r = await ben.post('/api/cabana', { start_date: '2030-05-01', check_out_date: '2030-05-03', note: 'Two nights' });
  assert.equal(r.status, 201);
  const stay = r.body;
  assert.equal(stay.nights, 2);
  assert.equal(stay.check_in_at, '2030-05-01T18:00');
  assert.equal(stay.check_out_at, '2030-05-03T08:00');
  assert.equal((await amy.post('/api/cabana', { start_date: '2030-05-03', check_out_date: '2030-05-04' })).status, 201, 'someone can check in the evening another checks out');
  assert.equal((await amy.post('/api/cabana', { start_date: '2030-05-02', check_out_date: '2030-05-02' })).status, 400, 'at least one night');
  // Ask for a late checkout: must be after 8am and no later than 5pm, before the next 6pm check-in
  assert.equal((await ben.post(`/api/cabana/${stay.id}/late-checkout`, { time: '18:00' })).status, 400);
  assert.equal((await ben.post(`/api/cabana/${stay.id}/late-checkout`, { time: '07:00' })).status, 400);
  assert.equal((await amy.post(`/api/cabana/${stay.id}/late-checkout`, { time: '11:00' })).status, 403, "not someone else's booking");
  sent.length = 0;
  r = await ben.post(`/api/cabana/${stay.id}/late-checkout`, { time: '11:00' });
  assert.equal(r.body.late_status, 'pending');
  assert.equal(r.body.check_out_at, '2030-05-03T08:00', 'still 8am until approved');
  await settle();
  assert.deepEqual(sent.map((x) => x.to), ['https://push.example/dad']);
  assert.equal(sent[0].title, 'Ben asks for a late checkout');
  assert.match(sent[0].body, /Leaving the Cabana at Fri,? 3 May, 11am instead of 8am/);
  assert.equal((await ben.post(`/api/cabana/${stay.id}/late-checkout/decision`, { decision: 'approve' })).status, 403, 'kids cannot approve');
  r = await dad.post(`/api/cabana/${stay.id}/late-checkout/decision`, { decision: 'approve', note: 'Enjoy the sleep-in' });
  assert.equal(r.body.late_status, 'approved');
  assert.equal(r.body.check_out_at, '2030-05-03T11:00');
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/ben');
  assert.match(sent.at(-1).title, /Late checkout approved: Fri,? 3 May, 11am/);
  assert.equal(sent.at(-1).body, 'Enjoy the sleep-in');
  assert.equal((await dad.post(`/api/cabana/${stay.id}/late-checkout/decision`, { decision: 'decline' })).status, 400, 'already answered');
  // Asking again needs a fresh approval; a decline keeps the usual time
  await ben.post(`/api/cabana/${stay.id}/late-checkout`, { time: '17:00' });
  r = await dad.post(`/api/cabana/${stay.id}/late-checkout/decision`, { decision: 'decline' });
  assert.equal(r.body.check_out_at, '2030-05-03T08:00');
  await settle();
  assert.equal(sent.at(-1).title, 'No late checkout this time');
  // Requests can be made when booking; parents' own are approved straight away
  r = await amy.post('/api/cabana', { start_date: '2030-06-01', check_out_date: '2030-06-02', late_checkout: '12:00' });
  assert.equal(r.body.late_status, 'pending');
  assert.equal((await dad.get('/api/counts')).body.bookings, 1, 'the late checkout is waiting');
  r = await dad.post('/api/cabana', { start_date: '2030-07-01', check_out_date: '2030-07-02', late_checkout: '14:00' });
  assert.equal(r.body.check_out_at, '2030-07-02T14:00');
  // The family can change the usual times
  assert.equal((await dad.patch('/api/family', { cabana: { check_in: 9, check_out: 10 } })).status, 400);
  await dad.patch('/api/family', { cabana: { check_in: 17, check_out: 10 } });
  r = (await ben.get('/api/cabana')).body.find((k) => k.id === stay.id);
  assert.equal(r.check_in_at, '2030-05-01T17:00');
  assert.equal(r.check_out_at, '2030-05-03T10:00');
  assert.deepEqual((await ben.get('/api/me')).body.me.family.cabana, { check_in: 17, check_out: 10 });

  // Booking notifications can be switched off
  await ben.patch('/api/me/notifications', { bookings: false });
  sent.length = 0;
  await dad.post('/api/taxi', { child_id: benId, pickup_at: '2030-03-04T08:00', from_place: 'Home', to_place: 'School' });
  await settle();
  assert.equal(sent.length, 0);
});

test('Cabana morning use holds the night before but shows as not occupied', async (t) => {
  const { app } = makeApp(t);
  const dad = client(app);
  await dad.setup({ familyName: 'W', name: 'Dave', username: 'dave', password: 'password123', currency: 'AUD' });
  await dad.addMember({ role: 'parent', name: 'Mel', username: 'mel', password: 'password123' });
  await dad.addMember({ role: 'child', name: 'Lana', username: 'lana', password: '1111' });
  const mel = client(app); await mel.login('mel', 'password123');
  const lana = client(app); await lana.login('lana', '1111');
  const r = await mel.post('/api/cabana', { start_date: '2099-03-01', check_out_date: '2099-03-02', note: 'Trainer', morning_only: true });
  assert.equal(r.status, 201);
  assert.equal(r.body.morning_only, true);
  // The night is held: nobody else can sleep there.
  assert.equal((await lana.post('/api/cabana', { start_date: '2099-03-01', check_out_date: '2099-03-02' })).status, 409);
  const list = (await lana.get('/api/cabana?from=2099-02-01')).body;
  assert.equal(list[0].morning_only, true);
  // An ordinary booking isn't morning use.
  assert.equal((await lana.post('/api/cabana', { start_date: '2099-03-02', check_out_date: '2099-03-03' })).body.morning_only, false);
});
