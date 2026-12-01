'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const index = require('../../backend/services/providers/stays/nuitee/nuitee-price-index');
const collector = require('../../backend/services/domain/pricing/hotel-price-index/collector');
const store = require('../../backend/services/domain/pricing/hotel-price-index/store');
const memory = require('../../backend/services/domain/live-fares/hotel-price-memory');
const verification = require('../../backend/services/analytics/verification-analytics');

const env = { PRICE_INDEX_COLLECTION: 'on', PRICE_INDEX_STORAGE: 'on', PRICE_INDEX_PLANNING: 'on',
  FARE_MAP_OPPORTUNITY_BUILD: 'on', FARE_MAP_TABLE: 'must-not-read' };

test('old settings cannot collect, import, read or store restricted hotel inputs', async () => {
  let calls = 0;
  const forbidden = async () => { calls++; throw Error('unexpected I/O'); };
  const options = { env, allowProduction: true, apiKey: 'prod_fixture', hotelMemory: true, fetchFn: forbidden,
    dynamo: {send: forbidden}, budget: { reserve: forbidden } };
  const city = { cityId: 'fixture-city', cityName: 'Fixture', countryCode: 'CA' };
  for (const response of [
    await index.city(city, options), await index.hotels({ hotelIds: ['fixture-id'] }, options)
  ]) assert.deepEqual(response, { ok: false, reason: 'hotel-price-index-contained', sent: false });
  assert.equal((await collector.run({ cities: [city] }, options)).requests, 0);
  assert.equal((await store.write({ cityId: city.cityId }, options)).stored, false);
  assert.equal(await store.read(city.cityId, options), null);
  assert.equal((await store.loadAll(options)).size, 0);
  assert.equal((await memory.load(options)).size, 0);
  assert.equal(await memory.record([{ cityId: city.cityId, estimateUsd: 10, liveUsd: 20 }], options), 0);
  assert.equal(calls, 0);
});

test('retired tools stop before missing files, credentials or force settings can be used', () => {
  for (const file of ['nuitee-city-index-pilot','nuitee-price-index-probe','nuitee-price-basis-check','nuitee-price-index-refresh']) {
    const child = spawnSync(process.execPath, ['ops/providers/' + file + '.mjs', '--run', '--from-pilot', 'missing.gz'], { encoding: 'utf8' });
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /disabled by GV-HOTEL-COMPLIANCE-002/);
  }
  const child = spawnSync(process.execPath, ['ops/opportunities/run-after-collector.cjs', '--supervised', '--force'], {
    env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(child.status, 0);
  assert.equal(JSON.parse(child.stdout).reason, 'hotel-compliance-containment');
});

test('legacy live diagnostic entry points cannot send or persist a quote', async () => {
  const tools = ['ops/opportunities/live-comparison.mjs', 'ops/opportunities/pilot/fee-evidence-diagnostic.cjs',
    'ops/Run-GV-HOTEL-708B-Nuitee-Sandbox.mjs'];
  for (const file of tools) {
    const child = spawnSync(process.execPath, [file, '--execute', '--preflight'], { encoding: 'utf8',
      env: { ...process.env, GV_NUITEE_FEE_DIAGNOSTIC: 'approved', NUITEE_SANDBOX_API_KEY: '' } });
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /disabled by GV-HOTEL-COMPLIANCE-002/);
  }
  const pilot = require('../../ops/opportunities/pilot/pilot.cjs');
  await assert.rejects(pilot.handler({ preflight: true }), /disabled by GV-HOTEL-COMPLIANCE-002/);
});

test('verification logs retain flight, timing and outcome diagnostics but no stay or mixed totals', () => {
  const entry = verification.invocation({ event: {}, context: {}, query: {}, env: { GV_ANALYTICS_VERIFICATION_STAY_COSTS: 'on' },
    telemetry: { attempts: [{ cities: [], legs: [], planned: { flightsUsd: 50, hotelsUsd: 987654, totalUsd: 987704 },
      live: { confirmedFlightMinor: 5000, hotelsUsd: 458765, totalMinor: 987604, allStaysQuoted: true },
      firstLiveHotelsUsd: 458765, finalLive: { hotelsUsd: 458765 }, timing: { startsMs: 12 } }] } });
  const [row] = entry.verification.attempts;
  assert.deepEqual(row.planned, { flightsUsd: 50, protectedUsd: undefined });
  assert.equal(row.live.confirmedFlightMinor, 5000);
  assert.equal(row.live.allStaysQuoted, true);
  assert.deepEqual(row.timing, { startsMs: 12 });
  assert.doesNotMatch(JSON.stringify(entry), /987654|987704|458765|987604|hotelsUsd|firstLiveHotelsUsd|finalLive/);
});

test('saved-trip writes and reads legacy snapshots as itinerary metadata only', () => {
  const { normalizeInput, toPublicItem } = require('../../backend/services/accounts/saved-trips/staging-saved-trips-705c')._internal;
  const tripSnapshot = { kind: 'multi', sourceUrl: '/multi-city-trip.html?budget=2000&total=985432',
    tour: { cities: [{ cityId: 'lisbon-pt', hotel: { nuiteeLiveRate: { totalUsd: 985432 } } }],
      estimatedTotalUsd: 985432, legs: [{ departureDate: '2027-02-09', from: { code: 'YYZ' } }] } };
  const priceSnapshot = { totalBudget: 2000, currency: 'CAD', tripEstimate: 985432 };
  const input = normalizeInput({ name: 'Lisbon', tripSnapshot, priceSnapshot });
  const existing = toPublicItem({ tripId: { S: 'test-trip' }, tripSnapshotJson: { S: JSON.stringify(tripSnapshot) },
    priceSnapshotJson: { S: JSON.stringify(priceSnapshot) } });
  assert.doesNotMatch(JSON.stringify([input, existing]), /985432|nuiteeLiveRate/);
  assert.equal(input.tripSnapshot.value.tour.legs[0].departureDate, '2027-02-09');
  assert.equal(existing.tripSnapshot.tour.cities[0].cityId, 'lisbon-pt');
  assert.equal(existing.priceSnapshot.requiresRevalidation, true);
  assert.equal(existing.priceSnapshot.totalBudget, 2000);
});

test('production containment rejects legacy quote clients and supports a provider-free pause', async () => {
  const { handler } = require('../../backend/lambda');
  const scope = ['GV_REQUIRE_TRANSIENT_QUOTE_CLIENT', 'GV_HOTEL_RECOMMENDATIONS_PAUSED'];
  const previous = Object.fromEntries(scope.map(key => [key, process.env[key]]));
  process.env.GV_REQUIRE_TRANSIENT_QUOTE_CLIENT = 'on';
  delete process.env.GV_HOTEL_RECOMMENDATIONS_PAUSED;
  try {
    const stale = await handler({ rawPath: '/api/generated-tour', httpMethod: 'GET' });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.headers['Cache-Control'], 'no-store');
    const booking = await handler({ rawPath: '/api/booking-evidence', httpMethod: 'POST', body: '{"token":"old"}' });
    assert.equal(booking.statusCode, 409);
    const control = await handler({ rawPath: '/api/generated-tour-control', httpMethod: 'GET' });
    assert.equal(control.statusCode, 409);
    const date = await handler({ rawPath: '/api/generated-tour-date', httpMethod: 'POST', body: '{}' });
    assert.equal(date.statusCode, 409);
    process.env.GV_HOTEL_RECOMMENDATIONS_PAUSED = 'on';
    const paused = await handler({ rawPath: '/api/generated-tour', httpMethod: 'GET', queryStringParameters: { quotePolicy: 'transient-v1' } });
    assert.equal(paused.statusCode, 503);
    assert.equal(JSON.parse(paused.body).reason, 'hotel-verification-temporarily-unavailable');
  } finally {
    for (const key of scope) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  }
});
