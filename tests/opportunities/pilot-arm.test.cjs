'use strict';
// Three-arm pilot wrapper (ops/opportunities/pilot/pilot.cjs): offline only, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPilot, CASES, combinedEvidenceViolations } = require('../../ops/opportunities/pilot/pilot.cjs');

const base = { FARE_MAP_FLIGHT_CALIBRATION: 'off', FARE_MAP_TABLE: 'globevoy-fare-map', IGNAV_SHARED_LEASE: 'off', IGNAV_QUOTA_ENABLED: 'off',
  GV_ANALYTICS: 'on', GV_ANALYTICS_EXACT_VERIFICATION_INPUTS: 'off', GV_ANALYTICS_VERIFICATION_STAY_COSTS: 'off',
  FARE_MAP_REQUIRE_LIVE: 'true', FARE_MAP_OLD_ENGINE_FALLBACK: 'false', FARE_MAP_SHOW_ESTIMATES: 'false',
  GLOBEVOY_USE_MOCKS: 'false', ENABLE_IGNAV_FLIGHTS: 'true', ENABLE_NUITEE_LIVE_STAYS: 'true',
  GV_PILOT_LIVE: 'on', GV_PILOT_EXPIRES_AT: new Date(Date.now() + 3600_000).toISOString() };
const opp = { ...base, GV_PILOT_ARM: 'opportunity', FARE_MAP_VERIFICATION_STAGE1: 'on', FARE_MAP_OPPORTUNITY_CATALOGUE: 'on',
  FARE_MAP_VERIFICATION_BUDGET: '20', FARE_MAP_OPPORTUNITY_BUCKET: 'globevoy-opportunity-catalogues-216241083409' };
const ignav = 'https://ignav.com/api/fares/one-way';
const post = { method: 'POST' };

test('opportunity arm validates its settings and fails closed', async () => {
  const probe = () => ({ ok: true });
  const ok = createPilot({ env: { ...opp, GV_PILOT_LIVE: 'off' }, probe });
  assert.equal((await ok.handler({ preflight: true })).status.catalogue, 'on');
  for (const bad of [{ FARE_MAP_OPPORTUNITY_CATALOGUE: 'off' }, { FARE_MAP_VERIFICATION_BUDGET: '24' }, { FARE_MAP_VERIFICATION_STAGE1: 'off' },
    { FARE_MAP_OPPORTUNITY_BUCKET: 'other' }, { FARE_MAP_OPPORTUNITY_PREFIX: 'x' }, { FARE_MAP_OPPORTUNITY_BUILD: 'on' }, { FARE_MAP_FLIGHT_CALIBRATION: 'learn' }])
    await assert.rejects(createPilot({ env: { ...opp, GV_PILOT_LIVE: 'off', ...bad }, probe }).handler({ preflight: true }), /failed validation/);
  // The other arms must not read catalogues.
  await assert.rejects(createPilot({ env: { ...base, GV_PILOT_ARM: 'candidate', FARE_MAP_VERIFICATION_STAGE1: 'on', FARE_MAP_OPPORTUNITY_CATALOGUE: 'on', GV_PILOT_LIVE: 'off' }, probe })
    .handler({ preflight: true }), /failed validation/);
  assert.ok((await createPilot({ env: { ...opp, GV_PILOT_LIVE: 'off', FARE_MAP_OPPORTUNITY_PREFIX: 'opportunities-firstrun' }, probe }).handler({ preflight: true })).ok);
});

test('thirteen fixed cases, unknown or extra input blocked, each case once per container', async () => {
  assert.equal(Object.keys(CASES).length, 18);
  const pilot = createPilot({ env: opp, fetchImpl: async () => ({ status: 200 }), app: async () => ({ statusCode: 200, body: '{"tours":[]}' }) });
  await assert.rejects(pilot.handler({ caseId: 'nope' }), /blocked/);
  await assert.rejects(pilot.handler({ caseId: 'lon-3000-solo-member', budget: 9000 }), /blocked/);
  const r = await pilot.handler({ caseId: 'lon-3000-solo-member' });
  assert.equal(r.status.arm, 'opportunity');
  await assert.rejects(pilot.handler({ caseId: 'lon-3000-solo-member' }), /already consumed/);
});

test('shuffle case runs two pages, echoes shown and failed routes, 20 sends per page', async () => {
  const seenQueries = [];
  const pilot = createPilot({ env: opp, fetchImpl: async () => ({ status: 200 }), app: async event => {
    seenQueries.push(event.queryStringParameters);
    const sends = await Promise.allSettled(Array.from({ length: 25 }, () => pilot.fetch(ignav, post)));
    assert.ok(sends.filter(x => x.status === 'fulfilled').length <= 20);
    return { statusCode: 200, body: JSON.stringify({ tours: [], poolShownRoutes: ['YTO>LIM>BOG'], poolFailedRoutes: [{ route: 'YTO>CUN', scope: 'price' }] }) };
  } });
  const r = await pilot.handler({ caseId: 'tor-3000-solo-shuffle' });
  assert.equal(r.pages.length, 2);
  assert.equal(seenQueries[0].seenRoutes, undefined);
  assert.equal(seenQueries[1].seenRoutes, JSON.stringify(['YTO>LIM>BOG']));
  assert.equal(seenQueries[1].failedRoutes, JSON.stringify(['YTO>CUN']));
  assert.equal(r.totalSends, 40);
  assert.equal(seenQueries[0].origin, 'Toronto (YYZ)');
});

test('combined pilot requires actual catalogue use, complete exact pricing evidence and independent send counts', () => {
  const input = CASES['4000-couple-member'];
  const stay = { live: true, privateRoom: true, checkIn: '2027-04-11', checkOut: '2027-04-15',
    arrival: '2027-04-11', departure: '2027-04-15', amountMinor: 40000, mandatoryFeesMinor: 2000, currency: 'CAD' };
  const result = {
    caseId: '4000-couple-member',
    status: { arm: 'opportunity', verification: 'on', catalogue: 'on', learning: 'off' },
    totalSends: 5, usage: { ignav: { sends: 3 }, nuitee: { sends: 2 } },
    page: { status: 200, catalogue: { used: true, version: 'offline-catalogue' }, cards: [{
      totalMinor: 360000, stays: [stay, { ...stay, checkIn: '2027-04-15', arrival: '2027-04-15',
        checkOut: '2027-04-19', departure: '2027-04-19' }],
      legs: [{ live: true, exact: true, date: '2027-04-10', checkedDate: '2027-04-10', amountMinor: 190000, currency: 'CAD' }]
    }] }
  };
  assert.deepEqual(combinedEvidenceViolations(result, input), []);
  const invalid = (change, reason) => {
    const next = structuredClone(result);
    change(next, next.page, next.page.cards[0]);
    assert.ok(combinedEvidenceViolations(next, input).includes(reason), reason);
  };
  invalid((_, page) => { page.catalogue.used = false; }, 'catalogue-not-used');
  invalid((_, page) => { page.status = 500; }, 'invalid-page-response');
  invalid((_, __, card) => { card.totalMinor++; }, 'missing-or-over-budget-total');
  invalid((_, __, card) => { card.totalMinor = null; }, 'missing-or-over-budget-total');
  invalid((_, __, card) => { card.legs[0].checkedDate = '2027-04-11'; }, 'missing-exact-flight-evidence');
  invalid((_, __, card) => { card.stays[0].privateRoom = false; }, 'missing-private-stay-evidence');
  invalid((_, __, card) => { card.stays[0].checkOut = '2027-04-16'; }, 'missing-private-stay-evidence');
  invalid((next) => { next.totalSends++; }, 'provider-meter-invalid');
  assert.deepEqual(combinedEvidenceViolations(null, input), ['missing-combined-pilot-evidence']);
});

test('the existing-search Shuffle case sends that route as seen, shuffle=1, one page', async () => {
  const q = [];
  const pilot = createPilot({ env: opp, fetchImpl: async () => ({ status: 200 }), app: async e => { q.push(e.queryStringParameters); return { statusCode: 200, body: '{"tours":[]}' }; } });
  const r = await pilot.handler({ caseId: 'tor-2000-solo-shuffle-existing' });
  assert.equal(q.length, 1);
  assert.equal(q[0].shuffle, '1');
  assert.deepEqual(JSON.parse(q[0].seenRoutes), ['mexico-city-mx>guatemala-city-gt']);
  assert.equal(q[0].budget, '2000'); assert.equal(q[0].adults, '1'); assert.equal(q[0].poolShow, '1');
  assert.equal(r.pages, undefined);
});

test('with fallback tiers a complete one-city card passes the evidence check; incomplete shapes still fail', () => {
  const input = CASES['tor-2500-couple-member'];
  const stay = { live: true, privateRoom: true, checkIn: '2027-04-11', checkOut: '2027-04-15', arrival: '2027-04-11', departure: '2027-04-15', amountMinor: 40000, mandatoryFeesMinor: 0, currency: 'CAD' };
  const leg = d => ({ live: true, exact: true, date: d, checkedDate: d, amountMinor: 50000, currency: 'CAD' });
  const r = tiers => ({ caseId: 'tor-2500-couple-member', status: { arm: 'opportunity', verification: 'on', catalogue: 'on', learning: 'off', fallbackTiers: tiers },
    totalSends: 4, usage: { ignav: { sends: 2 }, nuitee: { sends: 2 } },
    page: { status: 200, catalogue: { used: true, version: 'v' }, cards: [{ totalMinor: 140000, stays: [stay], legs: [leg('2027-04-11'), leg('2027-04-15')] }] } });
  assert.deepEqual(combinedEvidenceViolations(r(true), input), []);
  assert.ok(combinedEvidenceViolations(r(false), input).includes('missing-private-stay-evidence'), 'strict rule without tiers');
  const broken = r(true); broken.page.cards[0].legs.pop();
  assert.ok(combinedEvidenceViolations(broken, input).includes('missing-private-stay-evidence'));
});
