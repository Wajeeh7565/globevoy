'use strict';
// GV-V54 Phase 2 task E: the offline layover-rule replay counts re-picked and lost legs without any provider request.
const test = require('node:test');
const assert = require('node:assert/strict');
const { replay } = require('../../ops/evidence/layover-rule-replay.cjs');

const seg = (from, to, dep, arr, durationMinutes) => ({ from, to, departLocal: dep, arriveLocal: arr, durationMinutes });
const fare = (amount, durationMinutes, segments) => ({ usableFare: true, partyTotalAmount: amount, currency: 'CAD', durationMinutes, stops: segments.length - 1, segments });
// VLC>YYZ shape from the V54 acceptance run: 22.5 h connection on the cheapest itinerary.
const longLayover = fare(600, 1980, [seg('VLC', 'LIS', '2027-01-19T06:00', '2027-01-19T06:45', 105), seg('LIS', 'YYZ', '2027-01-20T05:15', '2027-01-20T08:00', 525)]);
const shortConnection = fare(690, 840, [seg('VLC', 'LIS', '2027-01-19T06:00', '2027-01-19T06:45', 105), seg('LIS', 'YYZ', '2027-01-19T09:15', '2027-01-19T12:00', 525)]);
const eightHours = fare(520, 1110, [seg('RAK', 'MAD', '2027-01-19T06:00', '2027-01-19T07:30', 90), seg('MAD', 'YYZ', '2027-01-19T15:30', '2027-01-19T19:30', 540)]);
const nonstop = fare(400, 480, [seg('LIS', 'YYZ', '2027-01-19T12:00', '2027-01-19T15:00', 480)]);

const results = [
  { ok: true, cheapest: longLayover, itineraries: [longLayover, shortConnection] },
  { ok: true, cheapest: eightHours, itineraries: [eightHours] },
  { ok: true, cheapest: nonstop, itineraries: [nonstop] }
];

test('4 h rule: the 22.5 h connection is re-picked, the 8 h-only leg is lost, the nonstop is unchanged', () => {
  const r = replay(results, 240, 1);
  assert.equal(r.legs, 3);
  assert.deepEqual(r.cheapestVerdicts, { 'long-layover': 2, ok: 1 });
  assert.equal(r.repicked, 1);
  assert.equal(r.lostLegs, 1);
  assert.equal(r.premiumPct.p50, 15);
  assert.equal(r.hoursSaved.p50, 19);
});

test('a looser 12 h limit keeps the 8 h leg and still re-picks the 22.5 h connection', () => {
  const r = replay(results, 720, 1);
  assert.equal(r.lostLegs, 0);
  assert.equal(r.repicked, 1);
  assert.equal(r.cheapestVerdicts.ok, 2);
});
