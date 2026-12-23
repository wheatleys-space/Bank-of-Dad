import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client } from './helpers.js';

const PAGE = `<!DOCTYPE html><html><head><title>Plan</title></head><body><p>Hi</p>
<script>const v = localStorage.getItem('n'); localStorage.setItem('n', String((+v || 0) + 1));</script></body></html>`;

test('Trips: one shared plan, family only, parents edit and kids view', async (t) => {
  const { app } = makeApp(t);
  const dad = client(app);
  await dad.setup({ familyName: 'W', name: 'Dave', username: 'dave', password: 'password123', currency: 'AUD' });
  await dad.addMember({ role: 'parent', name: 'Mel', username: 'mel', password: 'password123' });
  await dad.addMember({ role: 'child', name: 'Lana', username: 'lana', password: '1111' });
  const mel = client(app); await mel.login('mel', 'password123');
  const kid = client(app); await kid.login('lana', '1111');

  // Only parents add trips.
  assert.equal((await kid.post('/api/trips', { name: 'Sneaky' })).status, 403);
  const trip = (await dad.post('/api/trips', { name: 'Europe 2027' })).body;
  assert.equal(trip.name, 'Europe 2027');
  assert.equal(trip.has_page, false);
  assert.deepEqual((await kid.get('/api/trips')).body.map((x) => x.name), ['Europe 2027']);

  // A page must look like a page.
  assert.equal((await dad.put(`/api/trips/${trip.id}/page`, { html: 'hello' })).status, 400);
  assert.equal((await kid.put(`/api/trips/${trip.id}/page`, { html: PAGE })).status, 403);
  assert.equal((await dad.put(`/api/trips/${trip.id}/page`, { html: PAGE })).status, 200);

  // The page is served to the family with its storage swapped for the shared plan and a nonce on its script.
  const view = await kid.get(`/trip/${trip.id}`);
  assert.equal(view.status, 200);
  assert.match(view.headers.get('content-type'), /text\/html/);
  assert.doesNotMatch(view.body, /localStorage/);
  assert.match(view.body, /__tripStorage\.getItem\('n'\)/);
  assert.match(view.body, /<script src="\/trip-bridge\.js\?v=2" data-trip="\d+"><\/script>/);
  assert.match(view.body, /<meta name="apple-mobile-web-app-title" content="Europe 2027">/);
  assert.match(view.body, new RegExp(`<link rel="manifest" href="/trip/${trip.id}/manifest.webmanifest"`));
  const man = await kid.get(`/trip/${trip.id}/manifest.webmanifest`);
  assert.equal(man.status, 200);
  assert.equal(JSON.parse(typeof man.body === 'string' ? man.body : JSON.stringify(man.body)).start_url, `/trip/${trip.id}`);
  assert.equal((await client(app).get(`/trip/${trip.id}/manifest.webmanifest`)).status, 401);
  // Old links still work.
  assert.equal((await kid.get(`/api/trips/${trip.id}/view`)).headers.get('location'), `/trip/${trip.id}`);
  const nonce = /<script nonce="([\w-]+)">/.exec(view.body)[1];
  const csp = view.headers.get('content-security-policy');
  assert.match(csp, new RegExp(`'nonce-${nonce}'`));
  assert.doesNotMatch(csp, /unsafe-eval/);

  // Not without logging in (sent to the login page), and not for another family.
  const anon = await client(app).get(`/trip/${trip.id}`);
  assert.equal(anon.status, 302);
  assert.equal(anon.headers.get('location'), `/?next=%2Ftrip%2F${trip.id}#/login`);
  assert.equal((await client(app).get(`/api/trips/${trip.id}/state`)).status, 401);

  // Saves merge by key, so Dad and Mel don't undo each other.
  assert.equal((await dad.put(`/api/trips/${trip.id}/state`, { set: { a: '1' } })).status, 200);
  assert.equal((await mel.put(`/api/trips/${trip.id}/state`, { set: { b: '2' } })).status, 200);
  assert.equal((await mel.put(`/api/trips/${trip.id}/state`, { set: { c: '3' }, del: ['a'] })).status, 200);
  const st = (await kid.get(`/api/trips/${trip.id}/state`)).body;
  assert.deepEqual(st.state, { b: '2', c: '3' });
  assert.equal(st.can_edit, false);
  assert.equal((await dad.get(`/api/trips/${trip.id}/state`)).body.can_edit, true);
  assert.equal((await kid.put(`/api/trips/${trip.id}/state`, { set: { b: 'kid' } })).status, 403);
  assert.equal((await dad.put(`/api/trips/${trip.id}/state`, { set: { x: { not: 'a string' } } })).status, 400);
  assert.equal((await dad.get('/api/trips')).body[0].updated_by_name, 'Mel');

  // Rename and delete are for parents.
  assert.equal((await kid.patch(`/api/trips/${trip.id}`, { name: 'Mine' })).status, 403);
  assert.equal((await mel.patch(`/api/trips/${trip.id}`, { name: 'Europe 2027!' })).status, 200);
  assert.equal((await kid.del(`/api/trips/${trip.id}`)).status, 403);
  assert.equal((await dad.del(`/api/trips/${trip.id}`)).status, 200);
  assert.equal((await dad.get(`/api/trips/${trip.id}/state`)).status, 404);
});
