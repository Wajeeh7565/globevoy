'use strict';
// GV-REC-V2-V51: runtime time-zone rules (runtime-tzdata.js) and the schedule normaliser's use of them.
const test = require('node:test'), assert = require('node:assert/strict');
const rt = require('../../backend/services/shared/runtime-tzdata');
const norm = require('../../backend/services/domain/schedules/schedule-normalize');

test('runtimeInfo reports versions only and whether the rules are current', () => {
  const old = rt.runtimeInfo({ node: '24.15.0', icu: '78.2', tz: '2026a' });
  assert.deepEqual(Object.keys(old).sort(), ['icu', 'node', 'outdatedZones', 'tzdata', 'tzdataCurrent']);
  assert.equal(old.tzdataCurrent, false);
  assert.deepEqual(old.outdatedZones.sort(), ['America/Edmonton', 'America/Inuvik', 'America/Vancouver', 'America/Winnipeg']);
  assert.deepEqual(rt.runtimeInfo({ tz: '2026c' }).outdatedZones.sort(), ['America/Inuvik', 'America/Winnipeg']);
  const current = rt.runtimeInfo({ tz: '2026f' });
  assert.equal(current.tzdataCurrent, true); assert.deepEqual(current.outdatedZones, []);
  assert.equal(rt.runtimeInfo({}).tzdata, null, 'an unknown release is treated as outdated');
  assert.equal(rt.runtimeInfo({}).tzdataCurrent, false);
});

test('outdatedFor: only changed zones, only after the change, only for older releases', () => {
  const jan = Date.parse('2027-01-12T18:00:00Z'), oct = Date.parse('2026-10-15T18:00:00Z');
  assert.equal(rt.outdatedFor('America/Vancouver', jan, { tz: '2026a' }), true);
  assert.equal(rt.outdatedFor('America/Vancouver', jan, { tz: '2026b' }), false);
  assert.equal(rt.outdatedFor('America/Winnipeg', jan, { tz: '2026d' }), true);
  assert.equal(rt.outdatedFor('America/Vancouver', oct, { tz: '2026a' }), false, 'before the change both releases agree');
  assert.equal(rt.outdatedFor('America/Toronto', jan, { tz: '2026a' }), false);
});

test('normaliser: provider UTC is kept; a mismatch from outdated runtime rules is labelled as such', () => {
  // Air Canada YYZ -> YVR on 12 January 2027, provider local arrival with the current -07:00 offset.
  const move = { provider: 'test', queriedAirport: 'YYZ', observedSide: 'departure', number: 'AC 101', codeshareStatus: 'IsOperator',
    airline: { iata: 'AC' }, from: { iata: 'YYZ', timeZone: 'America/Toronto' }, to: { iata: 'YVR', timeZone: 'America/Vancouver' },
    departure: { scheduledUtc: '2027-01-12 13:00Z', scheduledLocal: '2027-01-12 08:00-05:00' },
    arrival: { scheduledUtc: '2027-01-12 18:10Z', scheduledLocal: '2027-01-12 11:10-07:00' } };
  const r = norm.normalizeMovement(move);
  assert.equal(r.arrivalUtc, '2027-01-12T18:10:00.000Z', 'UTC instant unchanged');
  assert.equal(r.providerArrivalLocal, '2027-01-12 11:10-07:00', 'provider local kept as given');
  assert.equal(r.localTimeBasis, process.versions.tz);
  if (process.versions.tz < '2026b') {
    // This runtime applies the pre-2026b rule (-08:00): the computed wall time is one hour behind the provider's.
    assert.deepEqual(r.flags, ['arrival-local-wall-mismatch', 'arrival-local-tzdata-outdated']);
    const { stats } = norm.buildDataset([move]);
    assert.equal(stats.localTimeDiscrepancies, 1);
    assert.equal(stats.localTimeDiscrepanciesFromOutdatedTzdata, 1);
  } else {
    assert.deepEqual(r.flags, []);
    assert.equal(r.arrivalLocal, '2027-01-12T11:10');
  }
  // A real provider error in an unchanged zone is never explained away.
  const wrong = norm.normalizeMovement({ ...move, departure: { ...move.departure, scheduledLocal: '2027-01-12 09:00-05:00' } });
  assert.ok(wrong.flags.includes('departure-local-wall-mismatch'));
  assert.ok(!wrong.flags.includes('departure-local-tzdata-outdated'));
});
