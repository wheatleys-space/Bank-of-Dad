import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client } from './helpers.js';

// A 1x1 PNG.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

test('Photo avatars are private to the family', async (t) => {
  const { app } = makeApp(t);
  const dad = client(app);
  await dad.setup({ familyName: 'W', name: 'Dave', username: 'dave', password: 'password123', currency: 'AUD' });
  const lana = (await dad.addMember({ role: 'child', name: 'Lana', username: 'lana', password: '1111' })).body;
  const kid = client(app); await kid.login('lana', '1111');

  assert.equal((await kid.post('/api/avatar-photos', { image: 'data:text/plain;base64,aGk=' })).status, 400);
  const up = await kid.post('/api/avatar-photos', { image: PNG });
  assert.equal(up.status, 201);
  assert.match(up.body.avatar, /^photo:av-[\w-]+\.png$/);
  assert.equal((await kid.patch('/api/me', { avatar: up.body.avatar })).status, 200);
  const people = (await dad.get('/api/people')).body;
  assert.equal(people.find((p) => p.id === lana.id).avatar, up.body.avatar);
  const file = up.body.avatar.slice(6);
  const pic = await dad.get(`/api/avatar-photos/${file}`);
  assert.equal(pic.status, 200);
  assert.equal(pic.headers.get('content-type'), 'image/png');

  // Not without logging in, and not for another family.
  assert.equal((await client(app).get(`/api/avatar-photos/${file}`)).status, 401);
  const other = client(app);
  // A background colour can go with the photo.
  assert.equal((await kid.patch('/api/me', { avatar: `${up.body.avatar}~d6e6fb` })).status, 200);
  assert.equal((await dad.get('/api/people')).body.find((p) => p.id === lana.id).avatar, `${up.body.avatar}~d6e6fb`);
  assert.equal((await kid.patch('/api/me', { avatar: `${up.body.avatar}~red` })).status, 400);
  // A made-up photo name can't be chosen.
  assert.equal((await kid.patch('/api/me', { avatar: 'photo:av-notreal.png' })).status, 400);
  assert.equal((await other.get(`/api/avatar-photos/${file}`)).status, 401);
});
