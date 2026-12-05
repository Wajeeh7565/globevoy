'use strict';
// GV-REC-V2-FIX-4: Planner V2 and the final itinerary guard share one stay-burden policy, and V2 judges complete trips
// with the guard as the live check will rebuild them (overnight arrivals, assumed connections). Also: the guard's
// rejection reasons are recorded per live check without place names.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const burden = require('../../backend/services/domain/routing/stay-burden');
const rf = require('../../backend/services/domain/routing/route-feasibility');
const feasibility = require('../../backend/services/domain/planner-v2/feasibility');
const core = require('../../backend/services/domain/planner-v2/planner-core');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const opt = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const graph = require('../../backend/services/domain/routing/global-route-graph');
const { catalogue } = require('../../backend/services/domain/planner-v2/city-catalogue');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const { calendarRows, mergeRowMaps, _internal: cal } = require('../../backend/services/domain/calendar/calendar-collector');
const { invocation } = require('../../backend/services/analytics/verification-analytics');
const { createNetwork } = require('../../backend/services/domain/flight-intelligence/network');
const winterSchedule = require('../../ops/planner-v2/flight-intelligence/winter-schedule.cjs');

// --- shared policy: the guard's numbers, unchanged --------------------------------------------------------------------
test('stay-burden tiers are the guard thresholds (2/3/4 nights; 30/44/56 usable hours)', () => {
  assert.deepEqual(burden.tier(2000, 6), { ultraLongHaul: false, longHaul: false, minimumNights: 2, minimumUsefulHours: 30 });
  assert.deepEqual(burden.tier(3000, 6), { ultraLongHaul: false, longHaul: true, minimumNights: 3, minimumUsefulHours: 44 });
  assert.deepEqual(burden.tier(2000, 8.5), { ultraLongHaul: false, longHaul: true, minimumNights: 3, minimumUsefulHours: 44 });
  assert.deepEqual(burden.tier(6500, 6), { ultraLongHaul: true, longHaul: true, minimumNights: 4, minimumUsefulHours: 56 });
  assert.deepEqual(burden.tier(1000, 13), { ultraLongHaul: true, longHaul: true, minimumNights: 4, minimumUsefulHours: 56 });
  assert.equal(burden.usableHours(3, 10, 10), 72 - 5.8 - 4.2);
});

const pos = (lat, lon, city, country) => ({ city, country, latitude: lat, longitude: lon });
const TORONTO = pos(43.65, -79.38, 'Toronto', 'Canada');
const tourOf = (stops, legs) => ({ origin: TORONTO, stops, legs: legs || [...stops, null].map(() => ({ mode: 'flight', transfers: 1 })), totalNights: stops.reduce((a, s) => a + s.nights, 0) });

test('the guard still rejects and accepts exactly as before (thresholds moved, not changed)', () => {
  const porto = n => ({ ...pos(41.15, -8.61, 'Porto', 'Portugal'), airportCode: 'OPO', nights: n });
  const madrid = n => ({ ...pos(40.42, -3.70, 'Madrid', 'Spain'), airportCode: 'MAD', nights: n });
  const rejected = rf.evaluateTour(tourOf([porto(2), madrid(4)]), {});
  assert.equal(rejected.accepted, false);
  assert.ok(rejected.reasons.includes('insufficient-nights-for-travel-burden:Porto:3'));
  const accepted = rf.evaluateTour(tourOf([porto(3), madrid(4)]), {});
  assert.equal(accepted.accepted, true, accepted.reasons.join(','));
  for (const p of accepted.metrics.stopTravelProfiles) {
    const t = burden.tier(Math.max(p.inboundDistanceKm, p.outboundDistanceKm), p.maxTravelHours);
    assert.equal(p.minimumNights, t.minimumNights); assert.equal(p.minimumUsefulHours, t.minimumUsefulHours);
  }
});

test('route-feasibility.diagnose: rule codes and per-stop numbers, no place names', () => {
  const g = rf.evaluateTour(tourOf([{ ...pos(41.15, -8.61, 'Porto', 'Portugal'), airportCode: 'OPO', nights: 2 }, { ...pos(40.42, -3.70, 'Madrid', 'Spain'), airportCode: 'MAD', nights: 4 }]), {});
  const d = rf.diagnose(g);
  assert.equal(d.accepted, false);
  assert.ok(d.rules.includes('insufficient-nights-for-travel-burden'));
  assert.ok(!JSON.stringify(d).includes('Porto') && !JSON.stringify(d).includes('Madrid'));
  assert.equal(d.stops.length, 2); assert.equal(d.stops[0].nights, 2); assert.equal(d.stops[0].minimumNights, 3);
});

// --- arrival day offsets ----------------------------------------------------------------------------------------------
test('arrival day offset: overnight eastbound transatlantic, same-day short and southbound flights', () => {
  const day = '2027-02-07';
  assert.equal(burden.arrivalDayOffset({ airborneHours: 7, distanceKm: 5700, departureDate: day, fromTimeZone: 'America/Toronto', toTimeZone: 'Europe/Lisbon' }), 1);
  assert.equal(burden.arrivalDayOffset({ airborneHours: 1.2, distanceKm: 500, departureDate: day, fromTimeZone: 'Europe/Lisbon', toTimeZone: 'Europe/Madrid' }), 0);
  assert.equal(burden.arrivalDayOffset({ airborneHours: 4.5, distanceKm: 3300, departureDate: day, fromTimeZone: 'America/Toronto', toTimeZone: 'America/Mexico_City' }), 0);
  assert.equal(burden.arrivalDayOffset({ airborneHours: 8, distanceKm: 6000, departureDate: day, fromTimeZone: 'Europe/Madrid', toTimeZone: 'America/Toronto' }), 0);
  // Unknown zones fall back to longitude / 15.
  assert.equal(burden.arrivalDayOffset({ airborneHours: 7, distanceKm: 5700, departureDate: day, fromLongitude: -79.4, toLongitude: -9.1 }), 1);
  assert.equal(burden.utcOffsetHours('America/Toronto', '2027-07-01'), -4);
  assert.equal(burden.utcOffsetHours('America/Toronto', '2027-01-15'), -5);
});

// --- V2 feasibility on registry cities --------------------------------------------------------------------------------
const cities = new Map(catalogue({}).map(c => [c.code, c]));
const originRow = opt._originRegistryRow(opt._internal.rows(), graph.resolveAnyOrigin('Toronto (YYZ)'));
const tripOf = (codes, nights, start) => { const all = ['YTO', ...codes, 'YTO'], legs = [], stays = []; let d = start;
  for (let i = 0; i < all.length - 1; i++) { legs.push({ from: all[i], to: all[i + 1], date: d, stops: null });
    if (i < codes.length) { stays.push({ city: codes[i], nights: nights[i] }); d = new Date(Date.parse(d) + nights[i] * 864e5).toISOString().slice(0, 10); } }
  return { cities: codes, stays, legs }; };

test('V46 Porto>Madrid: every 7-night split is rejected as the live check would rebuild it; 8 nights [4,4] passes', () => {
  const f = feasibility.createFeasibility({ originCode: 'YTO', originRow, cities });
  for (const n of [[2, 5], [3, 4], [4, 3], [5, 2]]) assert.equal(f.check(tripOf(['OPO', 'MAD'], n, '2027-02-07')).ok, false, JSON.stringify(n));
  const ok = f.check(tripOf(['OPO', 'MAD'], [4, 4], '2027-02-07'));
  assert.equal(ok.ok, true, ok.reasons.join(','));
  assert.deepEqual(ok.nights, [3, 4], 'the overnight arrival removes a night from Porto');
  assert.deepEqual(ok.offsets, [1, 0, 0]);
  assert.deepEqual(ok.assumedStops, [1, 0, 1], 'calendar legs carry no stops: long-haul legs assume one');
});

test('stayRule.minNights: the fewest nights the guard accepts, counted from the inbound departure date', () => {
  const f = feasibility.createFeasibility({ originCode: 'YTO', originRow, cities });
  assert.equal(f.minNights('YTO', 'OPO', 'MAD', { stops: null }, { stops: null }, '2027-02-07'), 4, 'overnight arrival + 3-night long-haul tier');
  assert.equal(f.minNights('YTO', 'CHI', 'YTO', { stops: 0, durationMinutes: 95 }, { stops: 0, durationMinutes: 95 }, '2027-02-07'), 2);
});

test('scheduled overnight arrivals anchor the stay once and retain the shared usable-hours minimum', () => {
  const winter = createNetwork(winterSchedule);
  const f = feasibility.createFeasibility({ originCode: 'YTO', originRow, cities });
  const scheduled = (from, to, date) => ({
    from, to, date,
    schedule: winter.journeys(from, date, { maxStops: 0 }).find(j => j.to === to),
  });
  const first = scheduled('YTO', 'CMN', '2027-01-11');
  const last = scheduled('LIS', 'YTO', '2027-01-23');
  const itinerary = (transferDay, nights) => ({
    end: '2027-01-23', legs: [first, scheduled('CMN', 'LIS', transferDay), last],
    stays: [{ city: 'CMN', checkIn: '2027-01-12', nights: nights[0] }, { city: 'LIS', checkIn: transferDay, nights: nights[1] }],
  });
  const trip = itinerary('2027-01-18', [6, 5]);
  assert.equal(f.leg('YTO', 'CMN', first, first.date).durationMinutes, 440);
  const result = f.check(trip);
  assert.equal(result.ok, true, result.reasons.join(','));
  assert.deepEqual(result.nights, [6, 5]);
  assert.deepEqual(result.offsets, [1, 0, 0]);
  assert.deepEqual(result.assumedStops, [null, null, null]);
  assert.ok(result.diagnostics.stops.every(s => s.usableHours >= s.minimumUsefulHours));
  assert.ok(f.check(itinerary('2027-01-21', [9, 2])).diagnostics.rules.includes('insufficient-nights-for-travel-burden'));
  trip.stays[0].nights = 7;
  assert.deepEqual(f.check(trip).reasons, ['schedule-date-or-chronology-mismatch']);
});

test('assumedLongHaulStops=0 and a known nonstop fare: only the fare data changes the assumption', () => {
  const f0 = feasibility.createFeasibility({ originCode: 'YTO', originRow, cities, assumedLongHaulStops: 0 });
  assert.deepEqual(f0.check(tripOf(['OPO', 'MAD'], [4, 3], '2027-02-07')).assumedStops, [0, 0, 0]);
  const f1 = feasibility.createFeasibility({ originCode: 'YTO', originRow, cities });
  const t = tripOf(['OPO', 'MAD'], [4, 3], '2027-02-07'); t.legs[2].stops = 0; t.legs[2].durationMinutes = 500;
  assert.equal(f1.check(t).ok, true, 'a known nonstop return makes Madrid a 3-night stop');
  assert.equal(feasibility.assumedStopsFor({ PLANNER_V2_ASSUMED_LONGHAUL_STOPS: '0' }), 0);
  assert.equal(feasibility.assumedStopsFor({ PLANNER_V2_ASSUMED_LONGHAUL_STOPS: 'x' }), 1);
  assert.equal(feasibility.enabledFor({}), true); assert.equal(feasibility.enabledFor({ PLANNER_V2_GUARD_FEASIBILITY: 'off' }), false);
});

// --- planner search with a stay rule ----------------------------------------------------------------------------------
function tinyInstance(stayRule) {
  const dates = ['2027-01-10'];
  const cityMap = new Map(['A', 'B'].map(c => [c, { code: c, countryCode: c, value: () => 1, minNights: 2, maxNights: 6, depth: 0.85 }]));
  return { origin: 'H', dates, cities: cityMap, stayRule,
    fare: () => ({ mu: Math.log(100), sd: 0.1, medianUsd: 100, stops: 0 }), stay: (c, d, n) => ({ mu: Math.log(50 * n), sd: 0.1, medianUsd: 50 * n }),
    neighbours: c => (c === 'H' ? ['A', 'B'] : ['A', 'B', 'H'].filter(x => x !== c)) };
}
test('planner search: a stay rule lengthens stays instead of producing trips below it; no rule = unchanged', () => {
  const q = { budgetUsd: 5000 };
  const plain = core.paretoDp(tinyInstance(null), q, { minDays: 4, maxDays: 10, maxCities: 2 });
  assert.ok(plain.all.some(t => t.stays[0].nights < 4), 'without a rule the planner uses the city minimum (2)');
  const ruled = core.paretoDp(tinyInstance({ minNights: (prev, city) => (prev === 'H' ? 4 : 2) }), q, { minDays: 4, maxDays: 10, maxCities: 2 });
  assert.ok(ruled.all.length > 0);
  for (const t of ruled.all) assert.ok(t.stays[0].nights >= 4, JSON.stringify(t.stays));
  assert.ok(ruled.all.some(t => t.cities.length === 2), 'multi-city trips remain, with longer first stays');
});

// --- runV2 end to end on a calendar with long-haul legs ---------------------------------------------------------------
test('runV2: every trip offered for the live check passes the guard as rebuilt; PLANNER_V2_GUARD_FEASIBILITY=off restores V46', async () => {
  const nowMs = Date.parse('2026-12-04T07:00:00Z'), day = 86400000, m = createCalendarMatrix(), iso = t => new Date(t).toISOString().slice(0, 10);
  const pairs = [['YTO', 'OPO', 380], ['OPO', 'YTO', 420], ['YTO', 'MAD', 400], ['MAD', 'YTO', 430], ['OPO', 'MAD', 60], ['MAD', 'OPO', 60], ['YTO', 'LIS', 390], ['LIS', 'YTO', 410],
    ['LIS', 'MAD', 55], ['MAD', 'LIS', 55], ['LIS', 'OPO', 40], ['OPO', 'LIS', 40]];
  for (let i = 14; i < 70; i++) for (const [from, to, p] of pairs) m.put({ from, to, date: iso(nowMs + i * day), priceUsd: p, stops: null, maxStops: 1, durationMinutes: null, observedAt: new Date(nowMs - 3600000).toISOString() });
  const discoveryRows = mergeRowMaps(null, calendarRows(m, [], cal.monthsFrom(nowMs, 7), nowMs));
  const query = { origin: 'Toronto (YYZ)', budget: 3500, currency: 'CAD', adults: 1 };
  const env = { PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35', PLANNER_V2_HOTEL_PREFETCH: 'on', PLANNER_V2_DEADLINE_MS: '8000' };
  const readRoutes = async () => [];
  const judge = feasibility.createFeasibility({ originCode: 'YTO', originRow, cities });
  const on = await v2.runV2(query, { readRoutes, now: nowMs, discoveryRows, env });
  assert.ok(on.ok); assert.ok(on.order.length > 0);
  for (const t of [...on.ranked, ...on.order]) assert.equal(judge.check(t).ok, true, t.cities.join('>') + ' ' + JSON.stringify(t.stays.map(s => s.nights)));
  assert.ok(on.ranked.some(t => t.cities.length > 1), 'multi-city trips are still offered');
  assert.ok(on.feasibility.checked > 0);
  assert.ok(v2.summary(on).feasibility);
  assert.ok(v2.summary(on).planned.every(p => Array.isArray(p.nights)));
  const off = await v2.runV2(query, { readRoutes, now: nowMs, discoveryRows, env: { ...env, PLANNER_V2_GUARD_FEASIBILITY: 'off' } });
  assert.deepEqual(off.feasibility, { enabled: false });
  assert.ok(off.ranked.some(t => !judge.check(t).ok), 'V46 behaviour: some ranked trips fail the guard as rebuilt');
});

// --- analytics: guard record is sanitised -----------------------------------------------------------------------------
test('verification analytics: a guard rejection is recorded as rule codes and numbers only', () => {
  const telemetry = { policy: 'p', deadlineMs: 1, maxSends: 1, elapsedMs: 1, estimatedPoolSize: 1, verifiedShownCount: 0, stopReason: 'x', usage: {}, flightMemory: {},
    attempts: [{ attempt: 1, poolRank: 1, cities: ['porto-pt', 'madrid-es'], legs: [], planned: {}, stage: 'itinerary', reason: 'fare-map-final-business-or-date-guard',
      live: { currency: 'CAD' }, guard: { rules: ['insufficient-nights-for-travel-burden', 'Porto:3 bad'], eligibilityBlocked: false, dateConsistent: true, nights: 6,
        stops: [{ nights: 2, minimumNights: 3, usableHours: 40.123, minimumUsefulHours: 44, inboundHours: 12.4, outboundHours: 3, city: 'Porto' }] } }] };
  const ev = invocation({ event: { requestContext: {} }, context: { awsRequestId: 'test' }, query: { origin: 'Toronto', budget: 2500, currency: 'CAD' }, telemetry, status: 200, latencyMs: 1, env: {}, algorithmVersion: 'test', searchId: 's', tripBudgetBand: '2000_3000' });
  const g = ev.verification.attempts[0].guard;
  assert.deepEqual(g.rules, ['insufficient-nights-for-travel-burden']);
  assert.deepEqual(g.stops[0], { nights: 2, minimumNights: 3, usableHours: 40.1, minimumUsefulHours: 44, inboundHours: 12.4, outboundHours: 3 });
  assert.ok(!JSON.stringify(g).includes('Porto'));
});
