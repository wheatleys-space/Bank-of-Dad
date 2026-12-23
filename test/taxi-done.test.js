import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client } from './helpers.js';

test('Taxi trips move to "done this week", drop off after a week, and can be cleared', async (t) => {
  // Sydney time: Fri 1 March 2030, 11am
  let clock = Date.parse('2030-03-01T00:00:00Z');
  const inst = makeApp(t, { now: () => clock });
  const dad = client(inst.app);
  const amy = client(inst.app);
  await dad.setup({ familyName: 'F', name: 'Dad', username: 'dad', password: 'supersecret', timeZone: 'Australia/Sydney' });
  await dad.addMember({ role: 'child', name: 'Amy', username: 'amy', password: '1111' });
  await amy.login('amy', '1111');

  const a = (await amy.post('/api/taxi', { pickup_at: '2030-03-01T15:00', from_place: 'School', to_place: 'Home' })).body;
  await dad.post(`/api/taxi/${a.id}/decision`, { decision: 'confirm' });
  await amy.post('/api/taxi', { pickup_at: '2030-03-01T17:00', return_at: '2030-03-01T19:00', from_place: 'Home', to_place: 'Netball' });
  const asap = (await amy.post('/api/taxi', { asap: true, from_place: 'Park', to_place: 'Home' })).body;
  await dad.post(`/api/taxi/${asap.id}/decision`, { decision: 'confirm' });

  const ids = async (who, scope) => (await who.get(`/api/taxi?scope=${scope}`)).body.map((x) => x.id);
  assert.equal((await ids(amy, 'upcoming')).length, 3);
  assert.equal((await ids(amy, 'done')).length, 0);

  // 12:30pm: the ASAP lift (asked at 11am) still counts as on its way for 2 hours.
  clock = Date.parse('2030-03-01T01:30:00Z');
  assert.deepEqual(await ids(amy, 'done'), []);
  // 4pm: the 3pm lift and the ASAP lift are done; the netball one hasn't happened yet.
  clock = Date.parse('2030-03-01T05:00:00Z');
  assert.deepEqual(await ids(amy, 'done'), [a.id, asap.id]);
  // 8pm: everything is done; the netball trip (still waiting for an answer) counts as done once its return time passes.
  clock = Date.parse('2030-03-01T09:00:00Z');
  assert.equal((await ids(dad, 'upcoming')).length, 1, 'a waiting request stays up for the rest of the day');
  clock = Date.parse('2030-03-01T13:30:00Z'); // 12:30am Saturday
  assert.equal((await ids(dad, 'done')).length, 3);
  assert.equal((await ids(dad, 'upcoming')).length, 0);

  // Only parents clear, and only finished trips are cleared.
  assert.equal((await amy.post('/api/taxi/clear-done', {})).status, 403);
  const later = (await amy.post('/api/taxi', { pickup_at: '2030-03-02T09:00', from_place: 'Home', to_place: 'Swim' })).body;
  await dad.post(`/api/taxi/${later.id}/decision`, { decision: 'confirm' });
  const r = await dad.post('/api/taxi/clear-done', {});
  assert.equal(r.body.cleared, 3);
  assert.deepEqual(await ids(dad, 'done'), []);
  assert.deepEqual(await ids(dad, 'upcoming'), [later.id]);

  // Uncleared trips drop off the done list a week later, but are still in the full history.
  clock = Date.parse('2030-03-02T00:00:00Z'); // 11am Saturday
  assert.deepEqual(await ids(dad, 'done'), [later.id]);
  clock = Date.parse('2030-03-10T00:00:00Z');
  assert.deepEqual(await ids(dad, 'done'), []);
  assert.equal((await ids(dad, 'past')).length, 4);
});
