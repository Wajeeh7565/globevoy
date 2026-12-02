'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./fare-map-fixtures.cjs');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
const { applyTravellerPricingToTour, priceTransportLeg } = require('../../backend/services/domain/pricing/traveller-pricing');
const { _internal: hotel } = require('../../backend/services/domain/live-fares/nuitee-live-stays');
const { createVerificationSession, stableVisitorSeed, torontoPolicy } = require('../../backend/services/domain/live-fares/verification-session');
const { invocation } = require('../../backend/services/analytics/verification-analytics');
const ignav = require('../../backend/services/providers/flights/ignav/ignav');
const nuitee = require('../../backend/services/providers/stays/nuitee/nuitee-hotel-708c');

const env = { ENABLE_FARE_MAP_OPTIMIZER: 'true', ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline',
  ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'offline', FARE_MAP_VISITOR_VARIETY: 'on',
  FARE_MAP_VERIFICATION_STAGE1: 'on' };

function torontoFixture() {
  const f = fixture(14);
  const origin = f.all.find(row => row.unifiedRegistry.cityId === 'toronto-ca');
  const home = optimizer._internal.code(origin);
  const rename = code => code === f.originCode ? home : code;
  const map = new Map();
  for (const fares of f.map.values()) {
    const values = fares.map(fare => ({ ...fare, origin: rename(fare.origin), destination: rename(fare.destination) }));
    map.set(`${values[0].origin}#2027-03`, values);
    // Supply an independent one-city return four nights after the first departure.
    for (const fare of [...values]) if (fare.destination === home) values.push({ ...fare, departureDate: '2027-03-05' });
  }
  return { ...f.options, env, rows: [origin, ...f.dest], readRoutes: async (code, month) => map.get(`${code}#${month}`) || [] };
}

async function quoteFlights(tour, query, amount, partial = false) {
  const legs = tour.legs.map((leg, index) => {
    if (partial && index > 0) return leg;
    const evidence = { ...leg.providerDateEvidence, sourceType: 'LIVE', productionEligible: true,
      exactDateMatch: true, departureDate: leg.departureDate, providerCurrency: 'CAD', providerPartyTotalAmount: amount,
      segments: [{ arriveLocal: `${leg.departureDate}T15:00:00` }] };
    return priceTransportLeg({ ...leg, liveFareVerified: true, providerDateEvidence: evidence,
      cheapestOneWay: evidence }, query, { amountBasis: 'party-total', partyTotalAmountUsd: amount * 0.735 });
  });
  return { tour: applyTravellerPricingToTour({ ...tour, legs }, query), summary: { applied: true, partial } };
}

async function quoteHotels(tour, query, amount, fees = 0, privateRoom = true) {
  const stops = tour.stops.map(stop => ({ ...stop, hotel: { ...stop.hotel, name: 'Private hotel', provider: 'nuitee',
    livePriceVerified: true, estimatedStayUsd: (amount + fees) * 0.735, totalStayUsd: (amount + fees) * 0.735,
    nuiteeLiveRate: { sourceType: 'LIVE', privateRoom, amount, currency: 'CAD', totalUsd: (amount + fees) * 0.735,
      checkin: stop.arrivalDate, checkout: stop.departureDate, payAtHotelAmount: fees } } }));
  return { tour: applyTravellerPricingToTour({ ...tour, stops }, query), summary: { applied: true } };
}

async function page(overrides = {}, hooks = {}) {
  const old = process.env.ENABLE_GENERATED_TOUR_651A;
  process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  try {
    let telemetry;
    const result = await getGeneratedTour({ origin: 'Toronto (YYZ)', currency: 'CAD', budget: 2000, adults: 1,
      month: '2027-03', gid: 'stable-fixture-visitor', pool: '1', poolShow: '1', ...overrides }, {
      env: { ...env, ...hooks.env }, fareMap: { ...(hooks.fixture || torontoFixture)(), env: { ...env, ...hooks.env }, dynamo: hooks.dynamo },
      dynamo: hooks.dynamo, liveCheckDeadlineMs: hooks.deadlineMs, liveCheckMaxSends: hooks.maxSends,
      applyIgnavLiveFares: hooks.flights || ((tour, query) => quoteFlights(tour, query, 430)),
      applyNuiteeLiveStays: hooks.hotels || ((tour, query) => quoteHotels(tour, query, 180)),
      onVerification(data) { telemetry = data; hooks.onVerification?.(data); }
    });
    return { result, telemetry };
  } finally {
    if (old === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A;
    else process.env.ENABLE_GENERATED_TOUR_651A = old;
  }
}

test('a real private-room quote rescues a projected over-budget multi-city plan', async () => {
  const { result, telemetry } = await page({}, { flights: (tour, query) => quoteFlights(tour, query, 470) });
  assert.equal(result.poolMode, true);
  assert.equal(result.tour.stops.length, 2);
  assert.equal(result.tour.displayBudget.lineItems.exactTotal, 1770);
  assert.ok(telemetry.attempts.some(row => row.projectedOver && row.shown && row.attempt > 0));
});

test('the existing optimizer returns scoped failures and excludes a reversed failed route', async () => {
  let checks = 0;
  const first = await page({}, { env: { FARE_MAP_OPPORTUNITY_CATALOGUE: 'off' },
    flights: (tour, query) => quoteFlights(tour, query, checks++ === 0 ? 2500 : 430) });
  const [failure] = first.result.poolFailedRoutes;
  assert.equal(failure.scope, 'price');
  assert.equal(failure.retryAfterMs, 30 * 60 * 1000);
  const reverse = failure.route.split('>').reverse().join('>');
  const second = await page({ failedRoutes: JSON.stringify([reverse]) }, { env: { FARE_MAP_OPPORTUNITY_CATALOGUE: 'off' } });
  const tried = second.telemetry.attempts.map(row => row.cities.slice().sort().join('>'));
  assert.ok(tried.length);
  assert.ok(!tried.includes(failure.route.split('>').sort().join('>')));
});

test('Stage 1 defaults off and restores the v28 verification path when switched off', async () => {
  const legacyFlights = (tour, query, options) => {
    assert.equal(options.verification, undefined);
    return quoteFlights(tour, query, 320);
  };
  const legacyHotels = (tour, query, options) => {
    assert.equal(options.requirePrivateRoom, false);
    return quoteHotels(tour, query, 180, 0, false);
  };
  const query = { budget: 2300, varietySeed: 'legacy-comparator' };
  const legacyEnv = { FARE_MAP_STRICT_MULTI_CITY: 'on' };
  const unset = await page(query, { env: { ...legacyEnv, FARE_MAP_VERIFICATION_STAGE1: undefined }, flights: legacyFlights, hotels: legacyHotels });
  const off = await page(query, { env: { ...legacyEnv, FARE_MAP_VERIFICATION_STAGE1: 'off' }, flights: legacyFlights, hotels: legacyHotels });
  assert.ok(unset.result.tour);
  assert.equal(unset.result.tour.tourId, off.result.tour.tourId);
  assert.equal(unset.telemetry, undefined);
  assert.equal(off.telemetry, undefined);
  assert.equal(off.result.diagnostics.verification, undefined);
  assert.equal(off.result.diagnostics.flightMemory, undefined);
  let hotelCalls = 0;
  const preHotelGate = await page(query, { env: { ...legacyEnv, FARE_MAP_VERIFICATION_STAGE1: 'off' },
    flights: (tour, query) => quoteFlights(tour, query, 800),
    hotels: () => { hotelCalls++; } });
  assert.equal(preHotelGate.result.tour, null);
  assert.equal(hotelCalls, 0);
});

test('a confirmed mandatory flight floor skips hotels even with partial flight evidence', async () => {
  let stays = 0;
  const { result, telemetry } = await page({}, { flights: (tour, query) => quoteFlights(tour, query, 1800.01, true), hotels: () => { stays++; } });
  assert.equal(stays, 0);
  assert.equal(result.tour, null);
  assert.ok(telemetry.attempts.length > 0);
  assert.ok(telemetry.attempts.every(row => row.stage === 'flight-budget' && row.live.confirmedFlightMinor === 180001));
});

test('learn mode records rejected exact flight quotes without reading observations or changing verification', async () => {
  const items = [];
  let observationQueries = 0;
  const dynamo = { async send(command) {
    const input = command.input;
    if (input.ExpressionAttributeValues?.[':pk']?.S?.startsWith('FLOBS#')) observationQueries++;
    if (input.RequestItems) items.push(...Object.values(input.RequestItems).flat().map(request => request.PutRequest.Item));
    return {};
  } };
  const flights = (tour, query) => quoteFlights(tour, query, 1800.01, true);
  const off = await page({}, { flights });
  const learn = await page({}, { flights, dynamo, env: { FARE_MAP_FLIGHT_CALIBRATION: 'learn', FARE_MAP_TABLE: 'offline' } });
  assert.equal(learn.result.tour, null);
  assert.deepEqual(learn.result.diagnostics.fareMapLiveAttempts, off.result.diagnostics.fareMapLiveAttempts);
  assert.ok(items.length > 0);
  assert.equal(observationQueries, 0);
  assert.ok(items.every(item => item.pk.S.startsWith('FLOBS#') && Number(item.ttl.N) > Date.now() / 1000));
  assert.deepEqual(learn.telemetry.flightMemory, { observed: items.length, written: items.length, failed: 0, timedOut: 0 });
  assert.deepEqual(learn.result.diagnostics.flightMemory, learn.telemetry.flightMemory);
  const event = invocation({ event: {}, context: {}, query: { budget: 2000 }, env: {}, algorithmVersion: 'test', telemetry: learn.telemetry });
  assert.deepEqual(event.verification.flightMemory, learn.telemetry.flightMemory);
});

test('a core exception waits for in-flight flight observation writes and preserves the original error', async () => {
  const original = new Error('post-flight pricing failed');
  let completed = 0;
  let telemetry;
  const dynamo = { async send(command) {
    if (!command.input.RequestItems) return {};
    await new Promise(resolve => setTimeout(resolve, 30));
    completed += Object.values(command.input.RequestItems).flat().length;
    return {};
  } };
  await assert.rejects(page({}, { env: { FARE_MAP_FLIGHT_CALIBRATION: 'learn', FARE_MAP_TABLE: 'offline' }, dynamo,
    hotels: () => ({ summary: { applied: true }, tour: { get stops() { throw original; } } }),
    onVerification(data) { telemetry = data; throw new Error('metrics sink failed'); }
  }), error => error === original);
  assert.ok(completed > 0);
  assert.deepEqual(telemetry.flightMemory, { observed: completed, written: completed, failed: 0, timedOut: 0 });
});

test('exact cap accepts equality, rejects one cent over including mandatory stay fees', async () => {
  const offer = (amount,fee) => ({ flights: (tour, query) => quoteFlights(tour, query, 400), hotels: (tour, query) => quoteHotels(tour, query, amount, fee) });
  const atCap = await page({ budget: 2000.01 }, offer(290,10));
  assert.equal(atCap.result.tour.displayBudget.lineItems.exactTotal, 1800);
  const over = await page({ budget: 2000.01 }, offer(290,10.01));
  assert.equal(over.result.tour, null);
  assert.ok(over.telemetry.attempts.some(row => row.stage === 'final-budget' && row.live.totalMinor === 180002));
});

test('at C$2,000 a verified international single can follow failed multis, above it singles are excluded', async () => {
  const flights = (tour, query) => tour.stops.length === 1 ? quoteFlights(tour, query, 250) :
    { tour, summary: { applied: false, reason: 'provider-unavailable' } };
  const exact = await page({}, { flights });
  assert.equal(exact.result.tour.stops.length, 1);
  assert.notEqual(exact.result.tour.stops[0].countryCode, 'CA');
  assert.ok(exact.telemetry.attempts.findIndex(row => row.shown) > 0);
  const above = await page({ budget: 2000.01 }, { flights });
  assert.equal(above.result.tour, null);
  assert.ok(above.telemetry.attempts.every(row => row.cities.length >= 2));
  assert.equal(torontoPolicy({ origin: 'YYZ', currency: 'CAD', budget: 2000.01 }).requireMulti, true);
});

test('Toronto guest and member share the lead and verify only private rooms', async () => {
  const guest = await page({ budget: 2300 });
  const member = await page({ budget: 2300, poolShow: '3' });
  assert.equal(guest.result.tour.tourId, member.result.tour.tourId);
  assert.equal(guest.result.tour.tourRole, 'best-balance');
  const shared = await page({ budget: 2300 }, { hotels: (tour, query) => quoteHotels(tour, query, 180, 0, false) });
  assert.equal(shared.result.tour, null);
  assert.ok(shared.telemetry.attempts.every(row => row.reason === 'fare-map-hotels-not-all-live'));
  assert.equal(stableVisitorSeed({ gid: 'same-visitor', sid: 'first' }), stableVisitorSeed({ gid: 'same-visitor', sid: 'shuffle' }));
  assert.notEqual(stableVisitorSeed({ gid: 'other-visitor' }), stableVisitorSeed({ gid: 'same-visitor' }));
});

test('the private-room filter rejects shared and unknown room labels for every party', () => {
  const room = (name, amount) => ({ offerId: 'offer', offerRetailRate: { amount, currency: 'CAD' },
    rates: [{ name, retailRate: { total: [{ amount, currency: 'CAD' }] } }] });
  const property = { hotelId: 'lp1', roomTypes: [room('Bed in a shared room', 35), room('Unknown', 50), room('Double Room', 120)] };
  const data = { data: [property], hotels: [{ id: 'lp1', name: 'Hotel' }] };
  for (const solo of [true, false]) {
    assert.equal(hotel.chooseOffer(data, 'CAD', { solo, requirePrivateRoom: true }).roomName, 'Double Room');
    assert.equal(hotel.chooseOffer({ ...data, data: [{ ...property, roomTypes: property.roomTypes.slice(0, 2) }] },
      'CAD', { solo, requirePrivateRoom: true }), null);
  }
});

test('private rooms may use mapped room names, with shared evidence and occupancy mismatch taking precedence', () => {
  const rate = (name, mappedRoomId, adultCount = 2) => ({ name, mappedRoomId, adultCount, childCount: 0,
    retailRate: { total: [{ amount: 10, currency: 'CAD' }] } });
  const offer = (offerId, rates) => ({ offerId, offerRetailRate: { amount: 100, currency: 'CAD' }, rates });
  const data = { data: [
    { hotelId: 'lp1', roomTypes: [offer('private', [rate('Deluxe', 1)]), offer('unknown', [rate('Standard', 2)]),
      offer('shared', [rate('Double Room', 3)]), offer('wrong-occupancy', [rate('Double Room', 1, 1)]),
      offer('translated-shared', [rate('Habitación compartida', 1)]), offer('shared-amenity', [rate('Double Room', 4)])] },
    { hotelId: 'lp2', roomTypes: [offer('hostel', [rate('Private Double Room', 1)])] },
    { hotelId: 'lp3', roomTypes: [offer('opaque-property', [rate('Private Double Room', 1)])] }
  ], hotels: [
    { id: 'lp1', name: 'Hotel', rooms: [{ id: 1, roomName: 'Queen Suite' },
      { id: 2, roomName: 'Standard', maxOccupancy: 2, bedTypes: [{ bedType: 'Double bed' }] },
      { id: 3, roomName: 'Double Room', bedTypes: [{ bedType: 'Bunk bed' }] },
      { id: 4, roomName: 'Double Room', roomAmenities: [{ name: 'Shared bathroom' }] }] },
    { id: 'lp2', name: 'Deluxe', hotelType: { name: 'Hostel' } },
    { id: 'lp3', name: 'Deluxe', hotelTypeId: 99 }
  ] };
  const counts = {};
  const selected = hotel.chooseOffer(data, 'CAD', { requirePrivateRoom: true, occupancies: [{ adults: 2, children: [] }],
    roomRejections: counts, all: true });
  assert.deepEqual(selected.map(row => [row.offerId, row.roomName]), [['private', 'Deluxe']]);
  assert.deepEqual(counts, { 'private-room-unconfirmed': 1, 'shared-room': 3, 'occupancy-mismatch': 1, 'hostel-property': 1,
    'property-class-unconfirmed': 1 });
  const multi = { ...data, data: [{ hotelId: 'lp1', roomTypes: [offer('two-rooms', [rate('Double Room', 1), rate('Standard', 2)])] }] };
  assert.equal(hotel.chooseOffer(multi, 'CAD', { requirePrivateRoom: true, roomCount: 2 }), null);
});

test('invocation analytics reports room rejection counts without provider labels or identifiers', async () => {
  const { result, telemetry } = await page({}, { hotels: async tour => ({ tour, summary: { applied: false, rows: [{
    index: 0, reason: 'no-confirmed-private-room', hotelId: 'private-hotel-id',
    roomRejections: { 'private-room-unconfirmed': 3, 'shared-room': 2, 'private-provider-label': 19 }
  }] } }) });
  assert.equal(result.tour, null);
  const event = invocation({ event: {}, context: {}, query: { budget: 2000 }, env: {}, algorithmVersion: 'test', telemetry });
  assert.deepEqual(event.verification.attempts[0].stayOutcomes, ['no-confirmed-private-room']);
  assert.deepEqual(event.verification.attempts[0].privateRoomRejections, [
    { stop: 0, counts: { 'shared-room': 2, 'private-room-unconfirmed': 3 } }
  ]);
  assert.doesNotMatch(JSON.stringify(event), /private-hotel-id|private-provider-label/);
});

test('one deadline returns promptly and aborts outstanding verification', async () => {
  let signal;
  const { result, telemetry } = await page({}, { deadlineMs: 35, flights: (_tour, _query, options) => {
    signal = options.verification.signal;
    return new Promise(() => {});
  } });
  assert.equal(result.tour, null);
  assert.equal(signal.aborted, true);
  assert.equal(telemetry.stopReason, 'verification-deadline');
  assert.equal(telemetry.attempts[0].reason, 'stopped-live-check-time-limit');
});

test('transport accounting includes a 200 before body failure and blocks the next provider at the shared cap', async () => {
  const session = createVerificationSession({ maxSends: 1 });
  const source = { stops: [], legs: [] };
  try {
    await session.verify(source, { verifyFlights: async (_tour, verification) => {
      const fare = await ignav.searchOneWay({ origin: 'YYZ', destination: 'LHR', departureDate: '2027-03-01', currency: 'CAD' }, {
        verification, env, requestGuard: { reserve: () => true }, fetchFn: async () => ({ status: 200, ok: true,
          text: async () => { throw new Error('body interrupted'); } }) });
      assert.equal(fare.ok, false);
      return {};
    }, verifyStays: async (_tour, _flights, verification) => {
      await assert.rejects(nuitee.postJson('https://unused.invalid/', {}, 'offline', { verification,
        fetch: async () => assert.fail('provider fetch exceeded cap') }), { code: 'verification-provider-budget' });
      return { reason: 'blocked' };
    } });
    const { usage } = session.snapshot(1, 0);
    assert.equal(usage.ignav.sends, 1);
    assert.equal(usage.ignav.http200, 1);
    assert.equal(usage.ignav.cancelled, 0);
    assert.equal(session.snapshot(1, 0).attempts[0].providerRequests[0].outcome, 'transport-error');
    assert.equal(usage.ignav.estimatedCostMicroUsd, 2000);
    assert.equal(usage.nuitee.sends, 0);
    assert.equal(usage.nuitee.estimatedCostMicroUsd, null);
  } finally { session.close(); }
});

test('page totals include Ignav requests interrupted before headers and after HTTP 200', async () => {
  const awaitAbort = signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const { result, telemetry } = await page({}, {
    deadlineMs: 120,
    flights: async (_tour, _query, { verification }) => {
      const search = (destination, fetchFn) => ignav.searchOneWay({ origin: 'YYZ', destination,
        departureDate: '2027-03-01', currency: 'CAD' }, {
        verification, env, requestGuard: { reserve: () => true }, fetchFn
      });
      await Promise.all([
        search('CDG', async (_url, { signal }) => awaitAbort(signal)),
        search('LIS', async (_url, { signal }) => ({ status: 200, ok: true, text: () => awaitAbort(signal) }))
      ]);
      return { reason: 'should-not-be-reported' };
    },
    hotels: () => assert.fail('a cancelled flight phase must not start hotels')
  });
  const { ignav: usage } = telemetry.usage;
  assert.equal(result.diagnostics.ignavCalls, 2);
  assert.equal(result.diagnostics.ignavUsage.fareRequests, 2);
  assert.equal(result.diagnostics.ignavUsage.cancelledRequests, 2);
  assert.equal(usage.http200, 1);
  assert.equal(usage.unknownStatus, 1);
  assert.equal(usage.timedOut, 0);
  assert.equal(usage.cancelled, 2);
  assert.equal(telemetry.attempts[0].timing.staysStartedMs, undefined);
  for (const row of telemetry.attempts[0].providerRequests) {
    assert.equal(row.outcome, 'deadline-cancelled');
    assert.ok(row.latencyMs > 0);
  }
});

test('a Nuitée transport timeout counts as a send and stays separate from deadline cancellation', async () => {
  const session = createVerificationSession({ deadlineMs: 1000 });
  try {
    await session.verify({}, { verifyFlights: async () => ({}), verifyStays: async (_tour, _flights, verification) => {
      await assert.rejects(nuitee.postJson('https://unused.invalid/', {}, 'offline', { verification,
        timeoutMs: 10, fetch: (_url, { signal }) => new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }) }), { code: 'rates-timeout' });
      return { reason: 'fixture-timeout' };
    } });
    const { usage, attempts } = session.snapshot(1, 0);
    assert.equal(usage.nuitee.sends, 1);
    assert.equal(usage.nuitee.unknownStatus, 1);
    assert.equal(usage.nuitee.timedOut, 1);
    assert.equal(usage.nuitee.cancelled, 0);
    assert.equal(attempts[0].providerRequests[0].outcome, 'timeout');
    assert.ok(attempts[0].timing.staysMs >= attempts[0].providerRequests[0].latencyMs);
  } finally { session.close(); }
});

test('a completed HTTP 200 application error survives a different stay running past the deadline', async () => {
  const session = createVerificationSession({ deadlineMs: 120 });
  try {
    await session.verify({}, { verifyFlights: async () => ({}), verifyStays: async (_tour, _flights, verification) => {
      const { RATE_URL } = nuitee;
      await Promise.allSettled([
        nuitee.postJson(RATE_URL, {}, 'offline', { verification, fetch: async () => ({
          status: 200, text: async () => JSON.stringify({ error: { code: 2001, message: 'private-payload' } })
        }) }),
        nuitee.postJson(RATE_URL, {}, 'offline', { verification,
          fetch: (_url, { signal }) => new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }) })
      ]);
      return { reason: 'should-not-be-reported' };
    } });
    const { attempts, usage } = session.snapshot(1, 0);
    assert.equal(attempts[0].reason, 'stopped-live-check-time-limit');
    assert.equal(usage.nuitee.sends, 2);
    assert.equal(usage.nuitee.cancelled, 1);
    const [completed, cancelled] = attempts[0].providerRequests;
    assert.deepEqual(completed.rateFailure, { category: 'inventory-unavailable', httpStatus: 200, supplierCode: 2001 });
    assert.equal(cancelled.outcome, 'deadline-cancelled');
    assert.doesNotMatch(JSON.stringify(attempts), /private-payload/);
  } finally { session.close(); }
});

test('supplier diagnostics survive the analytics projection without payload text', async () => {
  const { telemetry } = await page({}, { hotels: async tour => ({
    tour, summary: { rows: [{ index: 0, applied: false, reason: 'rates-inventory-unavailable',
      rateFailure: { category: 'inventory-unavailable', httpStatus: 200, supplierCode: 2001, message: 'private-payload' }
    }] }
  }) });
  const event = invocation({ event: {}, context: {}, query: {}, env, telemetry });
  assert.deepEqual(event.verification.attempts[0].stayRateFailures, [
    { stop: 0, category: 'inventory-unavailable', httpStatus: 200, supplierCode: 2001 }
  ]);
  assert.doesNotMatch(JSON.stringify(event), /private-payload/);
});

test('invocation telemetry suppresses exact inputs and stay costs unless independently enabled', async () => {
  const { telemetry } = await page();
  const base = { event: {}, context: { awsRequestId: 'test-request-id' }, query: { budget: 2000, gid: 'private-visitor',
    departureDate: '2027-03-01', nationality: 'private-nationality' }, algorithmVersion: 'test', party: { adults: 1 }, telemetry };
  const safe = invocation({ ...base, env: { IGNAV_API_KEY: 'private-secret' } });
  assert.equal(safe.inputs.budgetMinor, undefined);
  assert.equal(safe.verification.attempts[0].live.hotelsUsd, undefined);
  assert.doesNotMatch(JSON.stringify(safe), /private-|test-request-id|2027-03-01/);
  const exact = invocation({ ...base, env: { GV_ANALYTICS_EXACT_VERIFICATION_INPUTS: 'on' } });
  assert.equal(exact.inputs.budgetMinor, 200000);
  assert.equal(exact.inputs.departureDate, '2027-03-01');
  assert.equal(exact.verification.attempts[0].live.hotelsUsd, undefined);
  const changed = invocation({ ...base, env: { FARE_MAP_FLIGHT_CALIBRATION: 'learn' } });
  assert.notEqual(safe.configurationFingerprint, changed.configurationFingerprint);
});

// GV-AVAILABILITY-001 (FARE_MAP_FALLBACK_TIERS=on): international multi-city, international single,
// domestic multi-city, domestic single, at every budget and by the departure country.
const TIERS = { env: { FARE_MAP_FALLBACK_TIERS: 'on' } };
test('fallback tiers: above C$2,000 an international single follows failed multis (off: excluded)', async () => {
  const flights = (tour, query) => tour.stops.length === 1 ? quoteFlights(tour, query, 250) :
    { tour, summary: { applied: false, reason: 'provider-unavailable' } };
  const on = await page({ budget: 2500 }, { ...TIERS, flights });
  assert.equal(on.result.tour.stops.length, 1);
  assert.equal(on.result.tour.fallbackTier, 2);
  assert.notEqual(on.result.tour.stops[0].countryCode, 'CA');
  assert.equal(on.result.diagnostics.fallbackTiers.shown[0], 2);
  const off = await page({ budget: 2500 }, { flights });
  assert.equal(off.result.tour, null);
  const p = torontoPolicy({ origin: 'YYZ', currency: 'CAD', budget: 2500 }, null, { FARE_MAP_FALLBACK_TIERS: 'on' });
  assert.equal(p.requireMulti, false); assert.equal(p.allowInternationalSingle, true);
});

test('fallback tiers: a guest keeps international multi-city when one passes after a single passed first', async () => {
  let multiCalls = 0;
  const flights = (tour, query) => {
    if (tour.stops.length >= 2 && ++multiCalls === 1) return { tour, summary: { applied: false, reason: 'provider-unavailable' } };
    return quoteFlights(tour, query, tour.stops.length === 1 ? 250 : 430);
  };
  const r = await page({ budget: 2500 }, { ...TIERS, flights });
  assert.ok(r.result.tour.stops.length >= 2, 'multi-city preferred over the provisional single');
  assert.equal(r.result.tour.fallbackTier, 1);
  if (r.result.diagnostics.fallbackProvisional) assert.ok(r.telemetry.attempts.some(a => a.cities.length === 1 && a.reason === 'ok' && !a.shown));
});

// Deterministic domestic fixture: the Toronto fixture plus real Canadian registry destinations
// (eligible, not Toronto) with fares out of Toronto, between them and home.
function torontoDomesticFixture() {
  const base = torontoFixture(), all = optimizer._internal.rows(), I = optimizer._internal;
  const home = I.code(base.rows[0]);
  const seen = new Set([home]);
  const ca = all.filter(r => I.eligible(r) && String(r.unifiedRegistry?.countryCode || r.countryCode).toUpperCase() === 'CA' &&
    r.unifiedRegistry.cityId !== 'toronto-ca' && !r.unifiedRegistry.origin?.requiresGatewayTransfer).filter(r => { const c = I.code(r); if (!c || seen.has(c)) return false; seen.add(c); return true; }).slice(0, 4);
  const extra = [];
  const add = (from, to, priceUsd, departureDate) => extra.push({ origin: from, destination: to, month: '2027-03', departureDate, priceUsd,
    source: 'travelpayouts-cached', observedAt: new Date(Date.parse('2027-02-01T12:00:00Z')).toISOString(), stops: 0, durationMinutes: 90 });
  ca.forEach((r, i) => { const c = I.code(r); add(home, c, 110 + i, '2027-03-01'); ca.forEach((s2, k) => { if (i !== k) add(c, I.code(s2), 60 + k, '2027-03-05'); });
    add(c, home, 115 + i, '2027-03-05'); add(c, home, 118 + i, '2027-03-09'); });
  const readRoutes = async (code, month) => [...(await base.readRoutes(code, month)), ...extra.filter(f => f.origin === code && f.month === month)];
  return { ...base, rows: [...base.rows, ...ca], readRoutes, domestic: ca.map(r => r.unifiedRegistry.cityId) };
}

test('fallback tiers (deterministic domestic fixture): every international check fails, a Canadian trip is verified', async () => {
  const fx = torontoDomesticFixture();
  assert.ok(fx.domestic.length >= 2, 'fixture has real Canadian destinations: ' + fx.domestic.join(','));
  const intlFails = (tour, query) => tour.stops.every(st => st.countryCode !== 'CA')
    ? { tour, summary: { applied: false, reason: 'provider-unavailable' } } : quoteFlights(tour, query, 250);
  const r = await page({ budget: 2500 }, { ...TIERS, fixture: torontoDomesticFixture, flights: intlFails });
  const t = r.result.diagnostics.fallbackTiers;
  assert.ok((t.candidates.t3 || 0) + (t.candidates.t4 || 0) > 0, 'domestic candidates reached the queue');
  assert.ok(r.result.tour, 'a domestic trip is verified');
  assert.ok(r.result.tour.stops.some(st => st.countryCode === 'CA'));
  assert.ok([3, 4].includes(r.result.tour.fallbackTier));
  assert.ok(r.telemetry.usage.ignav.sends + r.telemetry.usage.nuitee.sends <= 20, 'the 20-request cap still holds');
  assert.ok(r.telemetry.attempts.filter(a => a.cities.every(c => !fx.domestic.includes(c))).length >= 1, 'international tried first');
  // International passes: the domestic backups are never preferred.
  const ok = await page({ budget: 2500 }, { ...TIERS, fixture: torontoDomesticFixture });
  assert.ok(ok.result.tour.stops.every(st => st.countryCode !== 'CA'));
  assert.ok(ok.result.tour.fallbackTier <= 2);
  // Switch off (V30): above C$2,000 no domestic or single-city fallback.
  const off = await page({ budget: 2500 }, { fixture: torontoDomesticFixture, flights: intlFails });
  assert.equal(off.result.tour, null);
});

test('fallback tiers: the guest first round checks up to three trips together, with a realistic fallback', async () => {
  const fx = torontoDomesticFixture();
  const intlFails = (tour, query) => tour.stops.every(st => st.countryCode !== 'CA')
    ? { tour, summary: { applied: false, reason: 'provider-unavailable' } } : quoteFlights(tour, query, 250);
  for (const adults of [1, 2]) {
    const r = await page({ budget: 2500, adults }, { ...TIERS, fixture: torontoDomesticFixture, flights: intlFails });
    const d = r.result.diagnostics;
    assert.ok(d.firstRoundWidth >= 2 && d.firstRoundWidth <= 3, 'first round width ' + d.firstRoundWidth);
    const first = r.telemetry.attempts.slice(0, d.firstRoundWidth);
    assert.ok(first.some(a => a.cities.some(c => fx.domestic.includes(c)) || a.cities.length === 1), 'a lower-tier fallback is in the first round');
    assert.ok(r.result.tour, 'a trip is verified for ' + adults + ' adult(s)');
    assert.ok(r.telemetry.usage.ignav.sends + r.telemetry.usage.nuitee.sends <= 20, 'the 20-request cap still holds');
  }
  // Narrower setting keeps the previous two-trip round.
  const two = await page({ budget: 2500 }, { env: { ...TIERS.env, FARE_MAP_GUEST_FIRST_ROUND: '2' }, fixture: torontoDomesticFixture, flights: intlFails });
  assert.ok(two.result.diagnostics.firstRoundWidth <= 2);
});

test('availability first: a confident affordable trip is in the first round and failed slots are refilled', async () => {
  const AVAIL = { env: { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on' } };
  const fx = torontoDomesticFixture();
  // Every international check fails at once (no request, like the final business/date guard).
  const intlFails = (tour, query) => tour.stops.every(st => st.countryCode !== 'CA')
    ? { tour, summary: { applied: false, reason: 'provider-unavailable' } } : quoteFlights(tour, query, 250);
  for (const adults of [1, 2]) {
    const r = await page({ budget: 2500, adults }, { ...AVAIL, fixture: torontoDomesticFixture, flights: intlFails });
    const d = r.result.diagnostics;
    assert.ok(d.availability && d.availability.found > 0, 'rescue diagnostics present');
    assert.ok(r.result.tour, 'a trip is verified for ' + adults + ' adult(s)');
    assert.ok(r.result.tour.stops.some(st => fx.domestic.includes(st.cityId)), 'the affordable domestic trip is shown');
    assert.ok(r.telemetry.usage.ignav.sends + r.telemetry.usage.nuitee.sends <= 20, 'the 20-request cap still holds');
    assert.ok(r.telemetry.attempts.length <= 8, 'at most 8 checks');
  }
  // International passes: it is still preferred over the confident domestic trip.
  const ok = await page({ budget: 2500 }, { ...AVAIL, fixture: torontoDomesticFixture });
  assert.ok(ok.result.tour.stops.every(st => st.countryCode !== 'CA'));
  // Switch off: unchanged (V32 tiers behaviour, no rescue diagnostics).
  const off = await page({ budget: 2500 }, { ...TIERS, fixture: torontoDomesticFixture, flights: intlFails });
  assert.equal(off.result.diagnostics.availability, undefined);
});

test('availability first: a check that fails fast frees its slot while slower checks run', async () => {
  const AVAIL = { env: { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on' } };
  let n = 0;
  const firstTwoFail = (tour, query) => (n++ < 2 ? { tour, summary: { applied: false, reason: 'provider-unavailable' } } : quoteFlights(tour, query, 250));
  const slowHotels = async (tour, query) => { await new Promise(r => setTimeout(r, 60)); return quoteHotels(tour, query, 120); };
  const r = await page({ budget: 2500 }, { ...AVAIL, fixture: torontoDomesticFixture, flights: firstTwoFail, hotels: slowHotels });
  assert.ok(r.result.diagnostics.verificationRefills >= 1, 'refills: ' + r.result.diagnostics.verificationRefills);
  assert.ok(r.result.tour, 'a trip is verified');
  assert.ok(r.telemetry.usage.ignav.sends + r.telemetry.usage.nuitee.sends <= 20);
});

test('availability first: when every live total is over the gate, the page names the closest live-priced trip', async () => {
  const AVAIL = { env: { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on' } };
  const r = await page({ budget: 2500 }, { ...AVAIL, fixture: torontoDomesticFixture, hotels: (tour, query) => quoteHotels(tour, query, 2400) });
  assert.equal(r.result.tour, null, 'nothing over the gate is shown as a trip');
  const nt = r.result.noTrip;
  assert.ok(nt && nt.liveOverBudget, 'recovery names a live-priced trip: ' + JSON.stringify(nt));
  assert.ok(nt.liveOverBudget.liveTotal > 2250 && nt.liveOverBudget.overBy > 0);
  assert.ok(nt.suggestedBudget >= nt.liveOverBudget.liveTotal / 0.9);
  assert.equal(nt.currency, 'CAD');
  if (process.env.GV_SHOW_NT) console.log(JSON.stringify(nt, null, 1));
});

// GV-REC-AVAILABILITY-004: FARE_MAP_MEMBER_FILL (off by default; member pages only).
const MEMBER_ENV = { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on', FARE_MAP_VERIFICATION_BUDGET: '20' };
const memberFill = mode => ({ env: { ...MEMBER_ENV, ...(mode ? { FARE_MAP_MEMBER_FILL: mode } : {}) }, fixture: torontoDomesticFixture });
const sendsOf = t => t.usage.ignav.sends + t.usage.nuitee.sends;
const routeOf = r => (r.result.tours || []).map(t => t.stops.map(s => s.cityId).join('>'));

test('member fill: off by default, and guests are unchanged when it is on', async () => {
  for (const budget of [1500, 2000, 3000]) {
    const unset = await page({ budget, poolShow: '3' }, memberFill());
    const off = await page({ budget, poolShow: '3' }, memberFill('off'));
    assert.deepEqual(routeOf(off), routeOf(unset));
    assert.equal(unset.result.diagnostics.memberFill, undefined);
    for (const adults of [1, 2]) {
      const g0 = await page({ budget, adults }, memberFill());
      const g1 = await page({ budget, adults }, memberFill('on'));
      assert.deepEqual(routeOf(g1), routeOf(g0), 'guest routes at C$' + budget);
      assert.deepEqual(g1.telemetry.attempts.map(a => a.cities), g0.telemetry.attempts.map(a => a.cities), 'guest checks at C$' + budget);
      assert.equal(g1.result.diagnostics.memberFill, undefined);
    }
  }
});

test('member fill (initial): a Toronto member page checks 4-5 trips first, within the request cap', async () => {
  const base = await page({ budget: 2000, poolShow: '3' }, memberFill());
  assert.ok(base.result.diagnostics.firstRoundWidth <= 3, 'baseline lead round ' + base.result.diagnostics.firstRoundWidth);
  const firstRound = r => r.telemetry.attempts.filter(a => a.timing.startedMs < 5);
  const maxCost = a => a.legs.length + 2 * a.cities.length;
  // Room for five: the first round is want + 2 spares.
  const roomy = await page({ budget: 2000, poolShow: '3' }, { ...memberFill('initial'), env: { ...MEMBER_ENV, FARE_MAP_MEMBER_FILL: 'initial', FARE_MAP_VERIFICATION_BUDGET: '40' } });
  assert.equal(firstRound(roomy).length, 5);
  // At the production cap the first round takes only trips whose maximum cost fits.
  const wide = await page({ budget: 2000, poolShow: '3' }, memberFill('initial'));
  assert.ok(firstRound(wide).length >= 3, 'first round ' + firstRound(wide).length);
  assert.ok(firstRound(wide).reduce((n, a) => n + maxCost(a), 0) <= 20, 'maximum cost of the first round fits the cap');
  assert.ok(sendsOf(wide.telemetry) <= 20);
});

test('member fill (refill): an early pass no longer stops refilling a member page', async () => {
  // Production s_478160fc: one trip passed at once, another failed early, the third was slow.
  const run = async mode => {
    let n = 0;
    const flights = (tour, query) => (n++ === 1 ? { tour, summary: { applied: false, reason: 'provider-unavailable' } } : quoteFlights(tour, query, 250));
    const hotels = async (tour, query) => { await new Promise(r => setTimeout(r, 40)); return quoteHotels(tour, query, 120); };
    return page({ budget: 2500, poolShow: '3' }, { ...memberFill(mode), flights, hotels });
  };
  const off = await run();
  const on = await run('refill');
  assert.ok((on.result.diagnostics.verificationRefills || 0) >= 1, 'refills ' + on.result.diagnostics.verificationRefills);
  assert.ok(on.result.tours.length >= off.result.tours.length);
  assert.equal(new Set(routeOf(on)).size, routeOf(on).length, 'distinct trips');
  assert.ok(on.result.tours.length <= 3 && on.telemetry.attempts.length <= 8 && sendsOf(on.telemetry) <= 20);
});

test('member fill (on): never forces trips over the 90% gate and respects a small request cap', async () => {
  const over = await page({ budget: 2500, poolShow: '3' }, { ...memberFill('on'), hotels: (tour, query) => quoteHotels(tour, query, 2400) });
  assert.equal((over.result.tours || []).length, 0);
  const base = await page({ budget: 2000, poolShow: '3' }, memberFill());
  const on = await page({ budget: 2000, poolShow: '3' }, memberFill('on'));
  const exact = t => Number(t.displayBudget?.lineItems?.exactTotal);
  for (const t of on.result.tours) assert.ok(Number.isFinite(exact(t)) && exact(t) <= 1800, 'within 90% of C$2,000: ' + exact(t));
  // Every trip passes here, so the page needs no refill: no extra checks beyond the first round.
  assert.ok(on.telemetry.attempts.length <= Math.max(5, base.telemetry.attempts.length), 'checks ' + on.telemetry.attempts.length);
  const tight = await page({ budget: 2000, poolShow: '3' }, { ...memberFill('on'), env: { ...MEMBER_ENV, FARE_MAP_MEMBER_FILL: 'on', FARE_MAP_VERIFICATION_BUDGET: '9' } });
  assert.ok(sendsOf(tight.telemetry) <= 9, 'sends ' + sendsOf(tight.telemetry));
  assert.ok(tight.telemetry.usage.ignav.cancelled + tight.telemetry.usage.nuitee.cancelled === 0, 'no check is cut off mid-way');
});

// GV-REC-WEEK1 quick fixes (all off by default).
test('stable results: the same search on the same day gives the same pool for every visitor', async () => {
  const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
  const { stableSearchSeed } = require('../../backend/services/domain/live-fares/verification-session');
  const q = { origin: 'Toronto (YYZ)', currency: 'CAD', budget: 5000, adults: 1 };
  assert.equal(stableSearchSeed({ ...q, gid: 'a' }, Date.parse('2027-01-05T10:00:00Z')), stableSearchSeed({ ...q, gid: 'b' }, Date.parse('2027-01-05T23:00:00Z')));
  assert.notEqual(stableSearchSeed(q, Date.parse('2027-01-05T10:00:00Z')), stableSearchSeed(q, Date.parse('2027-01-06T10:00:00Z')));
  const keys = r => (r.pool || r.tours || []).map(t => t.stops.map(s => s.cityId).join('>')).join('|');
  const run = async (extra, visitor) => { const fx = torontoDomesticFixture(); const e = { ...env, ...extra, FARE_MAP_VISITOR_VARIETY: 'on', FARE_MAP_EXPERIENCE: 'on' };
    return optimizer.search({ ...q, month: '2027-03', visitorId: visitor }, { ...fx, env: e, now: Date.parse('2027-01-05T10:00:00Z') }); };
  const a = await run({ FARE_MAP_STABLE_RESULTS: 'on' }, 'visitor-1'), b = await run({ FARE_MAP_STABLE_RESULTS: 'on' }, 'visitor-2');
  assert.equal(keys(a), keys(b));
  assert.equal(a.diagnostics.stableResults, true);
});

test('short trips: under about C$1,000 the search may offer 2-3 night trips; above it, unchanged', async () => {
  const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
  const nights = r => (r.pool || r.tours || []).map(t => t.totalNights);
  const run = async (budget, extra) => { const fx = torontoDomesticFixture(); return optimizer.search({ origin: 'Toronto (YYZ)', currency: 'CAD', budget, adults: 1, month: '2027-03' }, { ...fx, env: { ...env, ...extra } }); };
  const on = await run(900, { FARE_MAP_SHORT_TRIPS: 'on' });
  assert.ok(nights(on).some(n => n <= 3), 'short trips offered: ' + nights(on));
  const off = await run(900, {});
  assert.ok(nights(off).every(n => n >= 4) || nights(off).length === 0, 'unchanged when off: ' + nights(off));
  const high = await run(3000, { FARE_MAP_SHORT_TRIPS: 'on' }), highOff = await run(3000, {});
  assert.deepEqual(nights(high), nights(highOff));
});
