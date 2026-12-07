'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { audit, directionalProof } = require('../../ops/planner-v2/v51-admission-audit.cjs');

const evidenceAsOf = '2026-12-05T06:35:00Z';
const p = { from: 'YYZ', to: 'BHX', stops: 0, physicalScope: 'airport', evidencePurpose: 'passenger-scheduled',
  operatorConfirmed: true, observedAt: '2026-12-04T09:00Z', departureUtc: '2027-01-12T20:00Z', arrivalUtc: '2027-01-13T03:00Z',
  departureLocalDate: '2027-01-12', source: 'fixture' };

test('fresh dated evidence must be directional, airport-specific and protected where applicable', () => {
  const verify = row => directionalProof([row], ['YYZ'], ['BHX'], Date.parse(evidenceAsOf)).length;
  assert.equal(verify(p), 1);
  for (const update of [{ mirrored: true }, { to: 'LON' }, { physicalScope: 'market' }, { stops: 1 },
    { operatorConfirmed: false }, { observedAt: '2026-11-30T07:00Z' }, { observedAt: '2026-12-06T00:00Z' },
    { arrivalUtc: '2027-01-12T15:00Z' }]) assert.equal(verify({ ...p, ...update }), 0);
});

test('month-level bidirectionality alone never admits a city', () => {
  const handoff = { evidenceAsOf, markets: [], dynamicWithReturn: [],
    estimateOnlyTwoWay: [{ code: 'BHX', outMonths: 1, returnMonths: 2 }] };
  const older = { markets: [{ market: 'BHX', cityId: 'birmingham-gb', preferredAirport: 'BHX',
    accommodation: { agodaMapping: 'reconfirmed-exact' } }] };
  const [birmingham] = audit(handoff, older, null);
  assert.equal(birmingham.identity.stable, true);
  assert.equal(birmingham.accommodation.support, true);
  assert.equal(birmingham.status, 'needs additional evidence');
  assert.equal(birmingham.fares.exactDatedReturn, 0);
  assert.throws(() => audit(handoff, older, null, { evidenceAsOf: '2026-12-04' }), /same cutoff/);
});
