import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client } from './helpers.js';

test('ASAP lifts and the Taxi & Cabana calendar feed', async (t) => {
  const inst = makeApp(t);
  const dad = client(inst.app);
  const amy = client(inst.app);
  const ben = client(inst.app);
  await dad.setup({ familyName: 'Wheatley', name: 'Dad', username: 'dad', password: 'supersecret', timeZone: 'Australia/Sydney' });
  await dad.addMember({ role: 'child', name: 'Amy', username: 'amy', password: '1111' });
  await dad.addMember({ role: 'child', name: 'Ben', username: 'ben', password: '2222' });
  await amy.login('amy', '1111');
  await ben.login('ben', '2222');

  // ASAP: no date needed; stamped with now
  let r = await amy.post('/api/taxi', { asap: true, from_place: 'Library', to_place: 'Home' });
  assert.equal(r.status, 201);
  assert.equal(r.body.asap, true);
  assert.match(r.body.pickup_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.equal((await dad.get('/api/counts')).body.taxi, 1);

  // Bookings for the feed: a confirmed lift with a return trip, and a Cabana stay
  const lift = (await amy.post('/api/taxi', { pickup_at: '2030-01-15T16:30', from_place: 'School', to_place: 'Netball, Court 2', return_at: '2030-01-15T18:00' })).body;
  await dad.post(`/api/taxi/${lift.id}/decision`, { decision: 'confirm' });
  await ben.post('/api/taxi', { pickup_at: '2030-01-16T08:00', from_place: 'Home', to_place: 'Footy' });
  await ben.post('/api/cabana', { start_date: '2030-01-20', check_out_date: '2030-01-22', note: 'Sleepover' });

  // Each person gets a private link; webcal:// opens the iPhone "Subscribe" prompt
  const link = (await amy.get('/api/calendar/link')).body;
  assert.match(link.webcal, /^webcal:\/\/localhost\/api\/calendar\/[\w-]{20,}\.ics$/);
  assert.equal((await amy.get('/api/calendar/link')).body.https, link.https, 'the link stays the same');
  const path = new URL(link.https).pathname;

  const res = await inst.app.request(`http://localhost${path}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/calendar/);
  const ics = await res.text();
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  assert.match(ics, /X-WR-CALNAME:Wheatley: Taxi & Cabana/);
  // Sydney is UTC+11 in January: 4:30pm local = 05:30Z
  assert.match(ics, /DTSTART:20300115T053000Z/);
  assert.match(ics, /SUMMARY:School → Netball\\, Court 2/);
  assert.match(ics, /SUMMARY:Netball\\, Court 2 → School/, 'return trip');
  assert.match(ics, /SUMMARY:ASAP: Library → Home.*\(waiting\)/);
  assert.match(ics, /STATUS:TENTATIVE/);
  // Cabana: 6pm on the 20th (07:00Z) to 8am on the 22nd (21:00Z on the 21st)
  assert.match(ics, /SUMMARY:Cabana: Ben/);
  assert.match(ics, /DTSTART:20300120T070000Z\r\nDTEND:20300121T210000Z/);
  assert.ok(!ics.includes('Footy'), "kids don't see each other's lifts");
  for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75 * 2, 'lines are folded');

  // Parents see every lift, with who it's for
  const dadIcs = await (await inst.app.request(`http://localhost${new URL((await dad.get('/api/calendar/link')).body.https).pathname}`)).text();
  assert.match(dadIcs, /Home → Footy \(Ben\)/);

  // Resetting the link stops the old one working
  await amy.post('/api/calendar/reset');
  assert.equal((await inst.app.request(`http://localhost${path}`)).status, 404);
  assert.equal((await inst.app.request('http://localhost/api/calendar/short.ics')).status, 404);
});
