'use strict';
// Three-arm pilot wrapper (ops/opportunities/pilot/pilot.cjs): offline only, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPilot, CASES } = require('../../ops/opportunities/pilot/pilot.cjs');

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

test('ten fixed cases, unknown or extra input blocked, each case once per container', async () => {
  assert.equal(Object.keys(CASES).length, 10);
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
