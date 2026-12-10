'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const unifiedRegistry = require('../../backend/data/unified-city-registry-1000-668b.json');
const expansion = require('../../backend/services/domain/schedules/registry-expansion');
const { catalogue } = require('../../backend/services/domain/planner-v2/city-catalogue');
const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
const { applyIgnavLiveFares } = require('../../backend/services/domain/live-fares/ignav-live-fares');
const { applyNuiteeLiveStays } = require('../../backend/services/domain/live-fares/nuitee-live-stays');

const PROMOTED_PATH = path.resolve(__dirname, '../../backend/data/gv-registry-expansion-02-promoted.json');

function makeMockIgnavFetch(counters) {
  return async (_url, init) => {
    counters.ignav += 1;
    const body = JSON.parse(init.body || '{}');
    const from = body.origin;
    const to = body.destination;
    const dep = body.departure_date;
    const overnight = from === 'YYZ' && ['SOF', 'BUD', 'TAS', 'IST'].includes(to);
    const arr = overnight ? new Date(Date.parse(dep) + 86400000).toISOString().slice(0, 10) : dep;
    const shortHop = (from === 'SOF' && to === 'BUD') || (from === 'TAS' && to === 'IST') || (from === 'LHR' && to === 'SOF') || (from === 'SOF' && to === 'LHR');
    const price = shortHop ? 110 : 510;
    const dur = shortHop ? 120 : 540;
    const payload = {
      observed_at: new Date().toISOString(),
      origin: from,
      destination: to,
      departure_date: dep,
      adults: body.adults || 1,
      children: body.children || 0,
      itineraries: [{
        ignav_id: `ignav-${from}-${to}-${dep}`,
        price: { amount: price, currency: body.market === 'GB' ? 'GBP' : 'CAD', status: 'verified' },
        adults: body.adults || 1,
        children: body.children || 0,
        outbound: {
          carrier: 'Lufthansa',
          duration_minutes: dur,
          segments: [{
            marketing_carrier_code: 'LH',
            flight_number: '1426',
            departure_airport: from,
            arrival_airport: to,
            departure_time_local: `${dep}T18:00:00`,
            arrival_time_local: `${arr}T09:00:00`,
            duration_minutes: dur
          }]
        }
      }]
    };
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
  };
}

function makeMockNuiteeFetch(counters, { wrongCityForSofia = false } = {}) {
  const CITY_DATA = {
    sofia: { city: wrongCityForSofia ? 'Plovdiv' : 'Sofia', country: 'BG', lat: wrongCityForSofia ? 42.1354 : 42.6951, lng: wrongCityForSofia ? 24.7453 : 23.3248 },
    budapest: { city: 'Budapest', country: 'HU', lat: 47.4979, lng: 19.0402 },
    tashkent: { city: 'Tashkent', country: 'UZ', lat: 41.2647, lng: 69.2163 },
    istanbul: { city: 'Istanbul', country: 'TR', lat: 41.1500, lng: 28.8600 }
  };
  return async (_url, init) => {
    counters.nuitee += 1;
    const body = JSON.parse(init.body || '{}');
    const key = String(body.cityName || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    const meta = CITY_DATA[key] || { city: body.cityName || 'Budapest', country: body.countryCode || 'HU', lat: 47.4979, lng: 19.0402 };
    const cur = body.currency || 'CAD';
    const hid1 = `htl-${key}-001`;
    const hid2 = `htl-${key}-002`;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        hotels: [
          { id: hid1, name: `Grand Hotel ${meta.city}`, city: meta.city, country: meta.country, latitude: meta.lat, longitude: meta.lng, starRating: 4, rating: 8.4 },
          { id: hid2, name: `Sense Hotel ${meta.city}`, city: meta.city, country: meta.country, latitude: meta.lat + 0.002, longitude: meta.lng + 0.002, starRating: 5, rating: 9.4 }
        ],
        data: [
          {
            hotelId: hid1,
            roomTypes: [{
              offerId: `off-${hid1}`,
              offerRetailRate: { amount: 360, currency: cur },
              rates: [{
                name: 'Private Standard Queen Room',
                adultCount: 1, childCount: 0, childrenAges: [],
                boardName: 'Room Only',
                retailRate: { total: [{ amount: 360, currency: cur }], taxesAndFees: [] },
                cancellationPolicies: { refundableTag: 'RFN' }
              }]
            }]
          },
          {
            hotelId: hid2,
            roomTypes: [{
              offerId: `off-${hid2}`,
              offerRetailRate: { amount: 520, currency: cur },
              rates: [{
                name: 'Private Deluxe King Room',
                adultCount: 1, childCount: 0, childrenAges: [],
                boardName: 'Bed and Breakfast',
                retailRate: { total: [{ amount: 520, currency: cur }], taxesAndFees: [] },
                cancellationPolicies: { refundableTag: 'RFN' }
              }]
            }]
          }
        ]
      })
    };
  };
}

test('promoted air destination artifact enforces 21 clean additions, preserves Udaipur/Varanasi holds and canonical conflicts, and fails closed on tampering', () => {
  const loaded = expansion.loadPromotedDestinations({ force: true });
  assert.equal(loaded.active, true);
  assert.equal(loaded.promotedCount, 21);
  assert.equal(loaded.rows.length, 21);
  assert.equal(loaded.excludedValidated.length, 9);

  // Preserve all 1,000 canonical registry records untouched
  assert.equal(unifiedRegistry.records.length, 1000);
  const canonicalIds = new Set(unifiedRegistry.records.map(r => r.cityId));
  const canonicalAirports = new Set(unifiedRegistry.records.flatMap(r => [
    r.origin?.preferredAirportCode,
    ...(r.origin?.airportCodes || []),
    ...(r.destination?.airportCodes || [])
  ].filter(Boolean)));

  const rawPromoted = JSON.parse(fs.readFileSync(PROMOTED_PATH, 'utf8'));
  const promotedIds = new Set(rawPromoted.entries.map(e => e.cityId));
  const promotedAirports = new Set(rawPromoted.entries.map(e => e.airportCode));
  assert.equal(promotedAirports.size, 21);
  for (const entry of rawPromoted.entries) {
    assert.equal(canonicalIds.has(entry.cityId), false, `canonical ID collision: ${entry.cityId}`);
    assert.equal(canonicalAirports.has(entry.airportCode), false, `canonical airport collision: ${entry.airportCode}`);
  }

  // Identity holds MUST remain preserved (excluded)
  assert.equal(promotedIds.has('gvdi-in-udaipur'), false);
  assert.equal(promotedIds.has('gvdi-in-varanasi'), false);
  const holdIds = new Set(loaded.excludedValidated.filter(e => e.reason === 'c2-identity-hold-preserved').map(e => e.cityId));
  assert.deepEqual([...holdIds].sort(), ['gvdi-in-udaipur', 'gvdi-in-varanasi']);

  // All 7 canonical duplicate / shared-airport conflicts MUST remain excluded
  for (const cid of ['gvdi-jp-naha', 'gvdi-bh-manama', 'gvdi-ro-cluj-napoca', 'gvdi-no-alesund', 'gvdi-mu-port-louis', 'gvdi-aw-oranjestad', 'gvdi-cw-willemstad']) {
    assert.equal(promotedIds.has(cid), false, `duplicate canonical conflict leaked: ${cid}`);
  }

  // All 39 surface-dependent destinations and 16 unvalidated air candidates MUST remain dormant
  const allAdditions = expansion.loadExpansion().additions;
  assert.equal(allAdditions.length, 85);
  for (const add of allAdditions) {
    if (add.requiresGatewayTransfer) assert.equal(promotedIds.has(add.cityId), false, `surface city promoted: ${add.cityId}`);
  }
  assert.equal(promotedIds.has('gvdi-bg-sofia'), true);
  assert.equal(promotedIds.has('gvdi-uz-tashkent'), true);

  // Fail-closed tampering checks
  const baseBytes = fs.readFileSync(path.resolve(__dirname, '../../backend/data/unified-city-registry-1000-668b.json'), 'utf8');
  const expansionBytes = fs.readFileSync(path.resolve(__dirname, '../../backend/data/gv-registry-expansion-02.json'), 'utf8');
  const raw = JSON.parse(fs.readFileSync(PROMOTED_PATH, 'utf8'));
  assert.throws(() => expansion.validatePromotedRelease({ baseBytes, expansionBytes, promoted: { ...raw, expansionSha256: '0'.repeat(64) } }), /hash|schema/i);

  const withUdaipur = structuredClone(raw);
  withUdaipur.entries.push({ ...raw.entries[0], cityId: 'gvdi-in-udaipur', airportCode: 'UDR', nuiteeCityName: 'Udaipur' });
  assert.throws(() => expansion.validatePromotedRelease({ baseBytes, expansionBytes, promoted: withUdaipur }), /identity-held|quarantine/i);

  const expNaha = expansion.loadExpansion().byCityId.get('gvdi-jp-naha');
  const withCanonicalDup = structuredClone(raw);
  withCanonicalDup.entries.push({
    ...raw.entries[0],
    cityId: expNaha.cityId,
    displayName: expNaha.displayName,
    country: expNaha.country,
    countryCode: expNaha.countryCode,
    latitude: expNaha.latitude,
    longitude: expNaha.longitude,
    timeZone: expNaha.timeZone,
    airportCode: expNaha.localAirports[0],
    nuiteeSearchCity: expNaha.displayName
  });
  assert.throws(() => expansion.validatePromotedRelease({ baseBytes, expansionBytes, promoted: withCanonicalDup }), /canonical|conflict|collision|airport/i);

  const withMissingNuiteeFees = structuredClone(raw);
  withMissingNuiteeFees.entries[0].evidence.nuiteeFeeAccountedStayVerified = false;
  assert.throws(() => expansion.validatePromotedRelease({ baseBytes, expansionBytes, promoted: withMissingNuiteeFees }), /evidence|nuitee|fee/i);
});

test('city-catalogue consumes the 21 promoted air destinations only when REGISTRY_EXPANSION_PROMOTED_V56=on without overriding canonical airports', () => {
  const base = catalogue({ env: { REGISTRY_EXPANSION_PROMOTED_V56: 'off' } });
  const promoted = catalogue({ env: { REGISTRY_EXPANSION_PROMOTED_V56: 'on' } });
  assert.equal(promoted.length, base.length + 21);

  assert.equal(base.some(c => c.cityId === 'gvdi-bg-sofia'), false);
  assert.equal(base.some(c => c.cityId === 'gvdi-uz-tashkent'), false);

  const sofia = promoted.find(c => c.cityId === 'gvdi-bg-sofia');
  assert.ok(sofia);
  assert.equal(sofia.code, 'SOF');
  assert.equal(sofia.row.expansionCandidate, true);
  assert.equal(sofia.row.nuiteeMarket.cityName, 'Sofia');

  const tashkent = promoted.find(c => c.cityId === 'gvdi-uz-tashkent');
  assert.ok(tashkent);
  assert.equal(tashkent.code, 'TAS');
  assert.equal(tashkent.row.expansionCandidate, true);

  // Canonical shared airports remain untouched and excluded duplicate identities never enter the catalogue
  assert.equal(promoted.find(c => c.code === 'OKA')?.cityId, 'okinawa-jp');
  for (const excludedId of ['gvdi-jp-naha', 'gvdi-bh-manama', 'gvdi-ro-cluj-napoca', 'gvdi-no-alesund', 'gvdi-mu-port-louis', 'gvdi-aw-oranjestad', 'gvdi-cw-willemstad', 'gvdi-in-udaipur', 'gvdi-in-varanasi']) {
    assert.equal(promoted.some(c => c.cityId === excludedId), false, `excluded identity leaked into catalogue: ${excludedId}`);
  }
});

test('promoted destinations (Sofia and Tashkent) flow end-to-end through V2 discovery, ranking, live Ignav/Nuitee verification, and portfolio serving', async () => {
  const prev651a = process.env.ENABLE_GENERATED_TOUR_651A;
  process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  try {
    const baseEnv = {
      ENABLE_GENERATED_TOUR_651A: 'true',
      ENABLE_FARE_MAP_OPTIMIZER: 'true',
      ENABLE_IGNAV_FLIGHTS: 'true',
      IGNAV_API_KEY: 'offline-test',
      ENABLE_NUITEE_LIVE_STAYS: 'true',
      NUITEE_SECRET_ID: 'offline-test',
      FARE_MAP_VERIFICATION_STAGE1: 'on',
      FARE_MAP_VERIFICATION_BUDGET: '20',
      PLANNER_V2: 'on',
      PLANNER_V2_QUALITY_V55: 'on',
      FARE_MAP_BUDGET_HARDENING: 'on',
      EXPERIENCE_PORTFOLIO_V56: 'on',
      EXPERIENCE_PORTFOLIO_FLEX_V56: 'off',
      CATALOGUE_OVERLAY_C2_V56: 'on',
      GATEWAY_DISCOVERY_V56: 'on',
      PUBLIC_V2_SERVING: 'off'
    };

    const sofiaRoutes = async (origin) => {
      if (origin === 'YTO' || origin === 'YYZ') {
        return [
          { origin: 'YTO', destination: 'SOF', departureDate: '2027-03-04', priceUsd: 380, price: 380, currency: 'USD', durationMinutes: 540, stops: 1 },
          { origin: 'YTO', destination: 'BUD', departureDate: '2027-03-04', priceUsd: 410, price: 410, currency: 'USD', durationMinutes: 540, stops: 1 }
        ];
      }
      if (origin === 'SOF') {
        return [
          { origin: 'SOF', destination: 'BUD', departureDate: '2027-03-09', priceUsd: 75, price: 75, currency: 'USD', durationMinutes: 85, stops: 0 }
        ];
      }
      if (origin === 'BUD') {
        return [
          { origin: 'BUD', destination: 'YTO', departureDate: '2027-03-14', priceUsd: 420, price: 420, currency: 'USD', durationMinutes: 570, stops: 1 },
          { origin: 'BUD', destination: 'YTO', departureDate: '2027-03-11', priceUsd: 420, price: 420, currency: 'USD', durationMinutes: 570, stops: 1 }
        ];
      }
      return [];
    };

    // 1. Promoted ON: Sofia is discovered, ranked, live-verified (marketVerified=true), and returned in V2 portfolio
    const c1 = { ignav: 0, nuitee: 0 };
    const envOn = { ...baseEnv, REGISTRY_EXPANSION_PROMOTED_V56: 'on' };
    const resOn = await getGeneratedTour({
      origin: 'Toronto (YYZ)', currency: 'CAD', budget: 3200, adults: 1, children: 0, rooms: 1, month: '2027-03', pool: '1', poolShow: '3'
    }, {
      env: envOn,
      plannerV2Mode: 'on',
      plannerV2Team: 'team-test',
      fareMap: { env: envOn, readRoutes: sofiaRoutes },
      applyIgnavLiveFares: (tour, q, o) => applyIgnavLiveFares(tour, q, { ...o, env: envOn, fetchFn: makeMockIgnavFetch(c1), fareCache: false }),
      applyNuiteeLiveStays: (tour, q, o) => applyNuiteeLiveStays(tour, q, { ...o, env: envOn, fetch: makeMockNuiteeFetch(c1), getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_test_key' }) })
    });

    assert.equal(resOn.ok, true);
    assert.equal(resOn.diagnostics?.plannerV2?.promotedDestinations, 21);
    const sofiaTours = (resOn.tours || []).filter(t => (t.stops || []).some(s => s.cityId === 'gvdi-bg-sofia'));
    assert.ok(sofiaTours.length >= 1, 'expected promoted Sofia itinerary in live-verified V2 portfolio');
    const sofiaTour = sofiaTours[0];
    assert.equal(sofiaTour.fareMap?.expansionCandidate, true);
    const sofiaStop = sofiaTour.stops.find(s => s.cityId === 'gvdi-bg-sofia');
    assert.equal(sofiaStop.hotel?.livePriceVerified, true);
    assert.equal(sofiaStop.hotel?.nuiteeLiveRate?.marketVerified, true);
    assert.ok(sofiaTour.legs.every(l => l.liveFareVerified === true));
    assert.ok(c1.ignav > 0 && c1.nuitee > 0);

    // 2. Negative control: wrong-city Nuitee response MUST fail expansion market verification for Sofia
    const cWrong = { ignav: 0, nuitee: 0 };
    const resWrong = await getGeneratedTour({
      origin: 'Toronto (YYZ)', currency: 'CAD', budget: 3200, adults: 1, children: 0, rooms: 1, month: '2027-03', pool: '1', poolShow: '3'
    }, {
      env: envOn,
      plannerV2Mode: 'on',
      plannerV2Team: 'team-test',
      fareMap: { env: envOn, readRoutes: sofiaRoutes },
      applyIgnavLiveFares: (tour, q, o) => applyIgnavLiveFares(tour, q, { ...o, env: envOn, fetchFn: makeMockIgnavFetch(cWrong), fareCache: false }),
      applyNuiteeLiveStays: (tour, q, o) => applyNuiteeLiveStays(tour, q, { ...o, env: envOn, fetch: makeMockNuiteeFetch(cWrong, { wrongCityForSofia: true }), getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_test_key' }) })
    });
    assert.equal((resWrong.tours || []).some(t => (t.stops || []).some(s => s.cityId === 'gvdi-bg-sofia')), false,
      'mismatched Nuitee hotel market MUST be rejected for promoted expansion destinations');

    // 3. Off-mode control: REGISTRY_EXPANSION_PROMOTED_V56=off MUST NOT discover Sofia
    const cOff = { ignav: 0, nuitee: 0 };
    const envOff = { ...baseEnv, REGISTRY_EXPANSION_PROMOTED_V56: 'off' };
    const resOff = await getGeneratedTour({
      origin: 'Toronto (YYZ)', currency: 'CAD', budget: 3200, adults: 1, children: 0, rooms: 1, month: '2027-03', pool: '1', poolShow: '3'
    }, {
      env: envOff,
      plannerV2Mode: 'on',
      plannerV2Team: 'team-test',
      fareMap: { env: envOff, readRoutes: sofiaRoutes },
      applyIgnavLiveFares: (tour, q, o) => applyIgnavLiveFares(tour, q, { ...o, env: envOff, fetchFn: makeMockIgnavFetch(cOff), fareCache: false }),
      applyNuiteeLiveStays: (tour, q, o) => applyNuiteeLiveStays(tour, q, { ...o, env: envOff, fetch: makeMockNuiteeFetch(cOff), getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_test_key' }) })
    });
    assert.equal((resOff.tours || []).some(t => (t.stops || []).some(s => s.cityId === 'gvdi-bg-sofia')), false);

    // 4. Second promoted destination proof: Tashkent (gvdi-uz-tashkent / TAS) + Istanbul (IST)
    const cTas = { ignav: 0, nuitee: 0 };
    const tashkentRoutes = async (origin) => {
      if (origin === 'YTO' || origin === 'YYZ') {
        return [
          { origin: 'YTO', destination: 'TAS', departureDate: '2027-03-04', priceUsd: 420, price: 420, currency: 'USD', durationMinutes: 600, stops: 1 },
          { origin: 'YTO', destination: 'IST', departureDate: '2027-03-04', priceUsd: 410, price: 410, currency: 'USD', durationMinutes: 540, stops: 0 }
        ];
      }
      if (origin === 'TAS') {
        return [{ origin: 'TAS', destination: 'IST', departureDate: '2027-03-09', priceUsd: 110, price: 110, currency: 'USD', durationMinutes: 260, stops: 0 }];
      }
      if (origin === 'IST') {
        return [
          { origin: 'IST', destination: 'YTO', departureDate: '2027-03-14', priceUsd: 420, price: 420, currency: 'USD', durationMinutes: 600, stops: 0 },
          { origin: 'IST', destination: 'YTO', departureDate: '2027-03-11', priceUsd: 420, price: 420, currency: 'USD', durationMinutes: 600, stops: 0 }
        ];
      }
      return [];
    };
    const resTas = await getGeneratedTour({
      origin: 'Toronto (YYZ)', currency: 'CAD', budget: 3500, adults: 1, children: 0, rooms: 1, month: '2027-03', pool: '1', poolShow: '3'
    }, {
      env: envOn,
      plannerV2Mode: 'on',
      plannerV2Team: 'team-test',
      fareMap: { env: envOn, readRoutes: tashkentRoutes },
      applyIgnavLiveFares: (tour, q, o) => applyIgnavLiveFares(tour, q, { ...o, env: envOn, fetchFn: makeMockIgnavFetch(cTas), fareCache: false }),
      applyNuiteeLiveStays: (tour, q, o) => applyNuiteeLiveStays(tour, q, { ...o, env: envOn, fetch: makeMockNuiteeFetch(cTas), getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_test_key' }) })
    });
    const tasTour = (resTas.tours || []).find(t => (t.stops || []).some(s => s.cityId === 'gvdi-uz-tashkent'));
    assert.ok(tasTour, 'expected promoted Tashkent itinerary in live-verified V2 portfolio');
    assert.equal(tasTour.fareMap?.expansionCandidate, true);
    assert.equal(tasTour.stops.find(s => s.cityId === 'gvdi-uz-tashkent')?.hotel?.nuiteeLiveRate?.marketVerified, true);
  } finally {
    if (prev651a === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A;
    else process.env.ENABLE_GENERATED_TOUR_651A = prev651a;
  }
});
