'use strict';
// GV-REC-RELIABILITY-007: hotels are requested under the supplier's own town name. Offline; the supplier and key are mocked.
const test = require('node:test');
const assert = require('node:assert/strict');
const { applyNuiteeLiveStays } = require('../../backend/services/domain/live-fares/nuitee-live-stays');
const { marketName, matchesMarket } = require('../../backend/services/providers/stays/nuitee/nuitee-market');
const { records } = require('../../backend/data/nuitee-market-names.json');
const registry = new Map(require('../../backend/data/unified-city-registry-1000.json').records.map(r => [r.cityId, r]));

const ON = { ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'globevoy/production/nuitee', NUITEE_MARKET_NAMES: 'on' };
const OFF = { ...ON, NUITEE_MARKET_NAMES: '' };
const QUERY = { currency: 'CAD', budget: '2500', adults: '2', rooms: '1', origin: 'YYZ' };
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const tour = stop => ({ legs: [
  { mode: 'flight', from: { code: 'YYZ' }, to: { code: 'AUA' }, departureDate: day(60), estimatedTransportUsd: 400 },
  { mode: 'flight', from: { code: 'AUA' }, to: { code: 'YYZ' }, departureDate: day(64), estimatedTransportUsd: 400 }
], stops: [{ nights: 4, hotel: { name: 'Estimate', estimatedStayUsd: 400 }, ...stop }] });
const supplier = (town, seen) => async (_url, init) => {
  const body = JSON.parse(init.body); seen.push(body.cityName);
  const hit = body.cityName === town;
  return { status: 200, text: async () => JSON.stringify({ data: hit ? [{ hotelId: 'lp1', roomTypes: [{ offerId: 'o1', offerRetailRate: { amount: 600, currency: 'CAD' },
    rates: [{ name: 'Double', boardName: 'Room only', adultCount: 2, childCount: 0, retailRate: { total: [{ amount: 600, currency: 'CAD' }], taxesAndFees: [] }, cancellationPolicies: { refundableTag: 'RFN' } }] }] }] : [],
    hotels: hit ? [{ id: 'lp1', hotelId: 'lp1', name: 'Beach Inn', rating: 8.4 }] : [] }) };
};
const run = async (stop, env, town, seen = []) => ({ seen, r: await applyNuiteeLiveStays(tour(stop), QUERY, { env, getSecretValue: async () => JSON.stringify({ apiKey: 'prod_test_not_real' }), fetch: supplier(town, seen) }) });
const ARUBA = { cityId: 'aruba-aw', city: 'Aruba', countryCode: 'AW' };

test('off by default: the request keeps the planner name and finds nothing, as today', async () => {
  assert.equal(marketName(ARUBA, {}), null);
  const { seen, r } = await run(ARUBA, OFF, 'Oranjestad');
  assert.ok(seen.length && seen.every(x => x === 'Aruba'), String(seen));
  assert.equal(r.summary.applied, false);
});

test('on: Aruba is requested under Oranjestad, gets a live hotel, and the trip still says Aruba', async () => {
  const { seen, r } = await run(ARUBA, ON, 'Oranjestad');
  assert.ok(seen.every(x => x === 'Oranjestad'), String(seen));
  assert.equal(r.summary.applied, true, JSON.stringify(r.summary));
  assert.equal(r.tour.stops[0].city, 'Aruba');
  assert.equal(r.tour.stops[0].hotel.name, 'Beach Inn');
});

test('on: other cities and a mismatched country keep their own name', async () => {
  assert.equal(marketName({ cityId: 'lisbon-pt', city: 'Lisbon', countryCode: 'PT' }, ON), null);
  assert.equal(marketName({ ...ARUBA, countryCode: 'US' }, ON), null);
  assert.equal(marketName({ cityId: 'constructor' }, ON), null);
  const { seen } = await run({ cityId: 'lisbon-pt', city: 'Lisbon', countryCode: 'PT' }, ON, 'Lisbon');
  assert.ok(seen.every(x => x === 'Lisbon'));
});

test('a hotel in another town or beyond 25 km still fails the market check', () => {
  const stop = { ...ARUBA, city: marketName(ARUBA, ON), latitude: 12.502222, longitude: -70.013885 };
  const hotel = { city: 'Oranjestad', country: 'aw', latitude: 12.522, longitude: -70.037 };
  assert.equal(matchesMarket(hotel, stop), true);
  assert.equal(matchesMarket({ ...hotel, city: 'Willemstad' }, stop), false);
  assert.equal(matchesMarket({ ...hotel, latitude: 13.2 }, stop), false);
});

test('every reviewed name belongs to a planner city in the same country and had hotels when checked', () => {
  for (const [id, r] of Object.entries(records)) {
    const city = registry.get(id);
    assert.ok(city, id);
    assert.equal(city.countryCode, r.countryCode, id);
    assert.ok(r.cityName && r.hotels >= 30 && r.hotels > r.sameName, id);
    assert.ok(r.hotelsWithRates > r.hotelsWithRatesToday, id);
  }
});
