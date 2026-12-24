import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client, settle } from './helpers.js';

test("Mum & Dad's Driving School: lessons, logbook and sign-off", async (t) => {
  const sent = [];
  const inst = makeApp(t, { pushSender: async (s, payload) => { sent.push({ to: s.endpoint, ...JSON.parse(payload) }); } });
  const dad = client(inst.app);
  const mum = client(inst.app);
  const izzy = client(inst.app);
  const lana = client(inst.app);
  await dad.setup({ familyName: 'F', name: 'Dave', username: 'dad', password: 'supersecret', timeZone: 'Australia/Sydney' });
  const mumId = (await dad.addMember({ role: 'parent', name: 'Mel', username: 'mel', password: 'supersecret' })).body.id;
  const izzyId = (await dad.addMember({ role: 'child', name: 'Izzy', username: 'izzy', password: '1111' })).body.id;
  await dad.addMember({ role: 'child', name: 'Lana', username: 'lana', password: '2222' });
  await mum.login('mel', 'supersecret');
  await izzy.login('izzy', '1111');
  await lana.login('lana', '2222');
  for (const [c, n] of [[dad, 'dad'], [mum, 'mum'], [izzy, 'izzy']]) {
    await c.post('/api/push/subscribe', { subscription: { endpoint: `https://push.example/${n}`, keys: { p256dh: 'k', auth: 'a' } } });
  }

  // Izzy asks Mum for a lesson; only Mum is told.
  let r = await izzy.post('/api/driving', { start_at: '2030-03-02T16:30', minutes: 60, supervisor_id: mumId, notes: 'Reverse parking' });
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'requested');
  const lesson = r.body;
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/mum');
  assert.equal(sent.at(-1).title, 'Driving lesson request from Izzy');
  assert.equal((await izzy.post('/api/driving', { start_at: '2020-01-01T10:00', minutes: 60 })).status, 400, 'past');
  assert.equal((await izzy.post(`/api/driving/${lesson.id}/decision`, { decision: 'confirm' })).status, 403);
  assert.equal((await dad.get('/api/counts')).body.driving, 1);
  assert.equal((await lana.get('/api/driving')).body.upcoming.length, 0, "kids don't see each other's lessons");

  r = await mum.post(`/api/driving/${lesson.id}/decision`, { decision: 'confirm' });
  assert.equal(r.body.status, 'booked');
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/izzy');
  assert.equal(sent.at(-1).title, 'Driving lesson confirmed by Mel');

  // A future lesson can't be logged yet; a past drive can, and waits for the supervisor's signature.
  assert.equal((await izzy.post('/api/driving/log', { lesson_id: lesson.id, start_at: '2030-03-02T16:30', minutes: 60 })).status, 400);
  r = await izzy.post('/api/driving/log', { start_at: '2026-01-10T18:00', minutes: 90, night_minutes: 45, supervisor_id: mumId, route: 'Home to the beach', skills: 'Roundabouts' });
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'logged');
  const drive = r.body;
  await settle();
  assert.equal(sent.at(-1).to, 'https://push.example/mum');
  assert.match(sent.at(-1).title, /Izzy logged a drive/);
  assert.equal((await izzy.post('/api/driving/log', { start_at: '2026-01-10T18:00', minutes: 30, night_minutes: 45, supervisor_id: mumId })).status, 400, 'night > whole');
  assert.equal((await izzy.post('/api/driving/log', { start_at: '2026-01-10T18:00', minutes: 30 })).status, 400, 'needs a supervisor');
  assert.equal((await izzy.post(`/api/driving/${drive.id}/sign`)).status, 403);
  assert.equal((await dad.get('/api/counts')).body.driving, 1, 'one drive to sign');

  r = await mum.post(`/api/driving/${drive.id}/sign`);
  assert.equal(r.body.status, 'signed');
  assert.equal(r.body.signed_by_name, 'Mel');

  // A parent's own entry is signed straight away.
  r = await dad.post('/api/driving/log', { learner_id: izzyId, start_at: '2026-01-12T07:00', minutes: 30 });
  assert.equal(r.body.status, 'signed');
  assert.equal(r.body.supervisor_name, 'Dave');

  const book = (await izzy.get('/api/driving')).body;
  assert.equal(book.target.minutes, 7200);
  assert.equal(book.totals.length, 1);
  assert.equal(book.totals[0].minutes, 120);
  assert.equal(book.totals[0].night_minutes, 45);
  assert.equal(book.log.length, 2);
  assert.equal((await dad.get('/api/driving')).body.totals.length, 2, 'parents see every learner');

  // Kids can't remove a signed drive; parents can.
  assert.equal((await izzy.post(`/api/driving/${drive.id}/cancel`)).status, 400);
  assert.equal((await dad.post(`/api/driving/${drive.id}/cancel`)).body.status, 'cancelled');
  assert.equal((await izzy.get('/api/driving')).body.totals[0].minutes, 30);
});
