'use strict';
// GV-REC-V2 hands-on fix 3 (4 December 2026): with hotel prefetch, the verification order no longer halves a trip's
// place per extra stay or divides it by sqrt(provider sends), so high-scoring two- and three-city trips are checked;
// single-city trips that are genuinely better still come first, and the caps are unchanged. Also: calendar legs are
// never given the cached-fare calibration, and V2 has no Price Index path. Offline; no provider calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const vp = require('../../backend/services/domain/planner-v2/verification-planner');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const I = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const { calendarRows, mergeRowMaps, _internal: cal } = require('../../backend/services/domain/calendar/calendar-collector');
const priceIndexStore = require('../../backend/services/domain/pricing/hotel-price-index/store');

// A trip as the planner gives it: legs out, between cities and home, one stay per city.
const trip = (cities, score, p) => ({ cities, key: cities.join('>'), start: '2027-01-10', pWithinLimit: p, ranking: { score },
  legs: cities.map((c, i) => ({ from: i ? cities[i - 1] : 'YTO', to: c, date: `2027-01-1${i}`, stops: 0 })).concat([{ from: cities.at(-1), to: 'YTO', date: '2027-01-19', stops: 0 }]),
  stays: cities.map((c, i) => ({ city: c, checkIn: `2027-01-1${i}`, nights: 3 })) });
const keys = r => r.order.map(t => t.key);

test('completion: with prefetch each extra stay costs one hotel request\'s on-time rate; sequential checks unchanged', () => {
  const on = { hotelPrefetch: true };
  assert.equal(vp.STAY_COMPLETION_PREFETCH, 0.9);
  assert.equal(vp.completion(trip(['A'], 1, 0.8), on), 1);
  assert.equal(vp.completion(trip(['A', 'B'], 1, 0.8), on), 0.9);
  assert.ok(Math.abs(vp.completion(trip(['A', 'B', 'C'], 1, 0.8), on) - 0.81) < 1e-12);
  // Without prefetch (and by default) the sequential model of fix 1 applies exactly.
  for (const c of [['A'], ['A', 'B'], ['A', 'B', 'C']]) {
    assert.equal(vp.completion(trip(c, 1, 0.8)), vp.quickness(trip(c, 1, 0.8)));
    assert.equal(vp.completion(trip(c, 1, 0.8), { hotelPrefetch: false }), 0.5 ** (c.length - 1));
  }
});

// The C$2,500 replay of 4 December 2026 (V44 code, production fare map, Toronto calendar): the best-ranked trip was
// Lisbon-Madrid, yet the sequential model filled the 20-send cap with six single-city trips and left it out.
const C2500 = [trip(['LIS', 'MAD'], 1.296, 0.9028), trip(['BOG'], 1.143, 0.8383), trip(['CUN'], 1.106, 0.8739), trip(['BOS'], 1.143, 0.8023),
  trip(['AGP'], 1.175, 0.8493), trip(['GUA'], 1.062, 0.9021), trip(['NYC'], 1.124, 0.8142), trip(['CHI'], 1.079, 0.8162), trip(['MEX'], 1.069, 0.9405),
  trip(['BCN'], 1.173, 0.8772), trip(['YVR'], 0.891, 0.8075), trip(['BNA'], 1.109, 0.8845)];

test('verification order: the best-ranked two-city trip is checked first with prefetch (it was left out before)', () => {
  const before = vp.plan(C2500, { maxChecks: 8, maxSends: 20 });
  assert.equal(before.model, 'sequential');
  assert.ok(!keys(before).includes('LIS>MAD'), 'the sequential model starves it (regression record)');
  const after = vp.plan(C2500, { maxChecks: 8, maxSends: 20, hotelPrefetch: true });
  assert.equal(after.model, 'prefetch');
  assert.equal(keys(after)[0], 'LIS>MAD');
  assert.ok(after.sends <= 20, 'the send cap still holds');
  assert.ok(after.order.length <= 8);
  // Nothing is forced: the rest of the order is still single-city trips, in ranking-and-probability order.
  assert.ok(after.order.slice(1).every(t => t.cities.length === 1));
});

test('verification order: a three-city trip with the best score and probability is not pushed behind single-city trips', () => {
  const ranked = [trip(['FLL'], 0.88, 0.95), trip(['MAD'], 1.0, 0.9), trip(['LIS', 'AGP', 'CMN'], 1.32, 0.9)];
  const before = keys(vp.plan(ranked, { maxChecks: 8, maxSends: 20 }));
  const after = keys(vp.plan(ranked, { maxChecks: 8, maxSends: 20, hotelPrefetch: true }));
  assert.equal(before.at(-1), 'LIS>AGP>CMN', 'last before: 0.25 for its stays and sqrt(7) sends');
  assert.equal(after[0], 'LIS>AGP>CMN');
});

test('verification order: single-city trips that are genuinely better still come first with prefetch', () => {
  // Higher pass probability and a similar score: the single-city trips win; the two-city trip keeps its place behind.
  const ranked = [trip(['LIS', 'MAD'], 1.1, 0.75), trip(['MEX'], 1.08, 0.94), trip(['BOG'], 1.05, 0.92)];
  const order = keys(vp.plan(ranked, { maxChecks: 8, maxSends: 20, hotelPrefetch: true }));
  assert.deepEqual(order, ['MEX', 'BOG', 'LIS>MAD']);
  // A multi-city trip with a lower score and the same probability is never put ahead.
  const order2 = keys(vp.plan([trip(['A', 'B'], 0.9, 0.9), trip(['C'], 1.0, 0.9)], { maxChecks: 8, hotelPrefetch: true }));
  assert.deepEqual(order2, ['C', 'A>B']);
});

test('verification caps: maxSends and maxChecks are enforced the same way with prefetch', () => {
  const ranked = [trip(['A', 'B', 'C'], 1.3, 0.9), trip(['D', 'E'], 1.2, 0.9), trip(['F'], 1.0, 0.9), trip(['G'], 1.0, 0.9), trip(['H'], 1.0, 0.9)];
  const p = vp.plan(ranked, { maxChecks: 8, maxSends: 12, hotelPrefetch: true });
  // D>E (0.9 x 1.2 x 0.9) then A>B>C (0.9 x 1.3 x 0.81): 5 + 7 = 12 sends; F (3 more) would exceed the cap.
  assert.equal(p.sends, 12); assert.deepEqual(keys(p), ['D>E', 'A>B>C']);
  const q = vp.plan(ranked, { maxChecks: 2, maxSends: 60, hotelPrefetch: true });
  assert.equal(q.order.length, 2);
  // execute() uses the same model and the same caps.
  return vp.execute(ranked, () => ({ pass: false, reason: 'over-budget' }), { want: 3, maxChecks: 8, maxSends: 12, hotelPrefetch: true })
    .then(r => { assert.ok(r.sendsUsed <= 12); assert.equal(r.shown.length, 0); });
});

// --- runV2: prefetch setting, calendar legs and calibration ----------------------------------------------------------
const rows = I.rows().filter(I.eligible), pos = new Map(rows.map(r => [I.code(r), r.unifiedRegistry]));
const near = ['CHI', 'NYC', 'BOS', 'WAS', 'MIA', 'YVR', 'YUL', 'PHL'].filter(c => pos.has(c));
const home = { latitude: 43.65, longitude: -79.38 };
const km = (a, b) => { const t = x => x * Math.PI / 180, dl = t(b.latitude - a.latitude), dn = t(b.longitude - a.longitude);
  return 12742 * Math.asin(Math.sqrt(Math.sin(dl / 2) ** 2 + Math.cos(t(a.latitude)) * Math.cos(t(b.latitude)) * Math.sin(dn / 2) ** 2)); };
const readRoutes = async (o, m) => { const a = o === 'YTO' ? home : pos.get(o); if (!a) return []; const out = [];
  for (const c of [...near, 'YTO']) { if (c === o) continue; const b = c === 'YTO' ? home : pos.get(c);
    for (const d of ['05', '12', '19', '26']) out.push({ origin: o, destination: c, departureDate: `${m}-${d}`, priceUsd: Math.round(45 + km(a, b) * 0.075), stops: 0, durationMinutes: 90, observedAt: new Date().toISOString(), source: 'travelpayouts-cached' }); }
  return out; };
const query = { origin: 'Toronto (YTO)', budget: 2500, currency: 'CAD', adults: 1 };
const CALIBRATION = { PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35' };

test('runV2: the order is planned with the prefetch model only when PLANNER_V2_HOTEL_PREFETCH=on; logged in the summary', async () => {
  const on = await v2.runV2(query, { readRoutes, env: { ...CALIBRATION, PLANNER_V2_HOTEL_PREFETCH: 'on' } });
  const off = await v2.runV2(query, { readRoutes, env: { ...CALIBRATION } });
  assert.deepEqual(on.verification.model, 'prefetch'); assert.deepEqual(off.verification.model, 'sequential');
  assert.equal(v2.summary(on).verification.model, 'prefetch');
  for (const r of [on, off]) assert.ok(r.verification.sends <= 20);
});

test('runV2 with the calibration and a calendar: calendar legs keep their observed price; cached legs are calibrated', async () => {
  const nowMs = Date.now(), day = 86400000, m = createCalendarMatrix(), iso = t => new Date(t).toISOString().slice(0, 10);
  for (let i = 14; i < 90; i++) for (const [from, to] of [['YTO', 'CHI'], ['CHI', 'YTO']])
    m.put({ from, to, date: iso(nowMs + i * day), priceUsd: 70, stops: 0, maxStops: 0, durationMinutes: 95, observedAt: new Date(nowMs - 3600000).toISOString() });
  const discoveryRows = mergeRowMaps(null, calendarRows(m, [], cal.monthsFrom(nowMs, 7), nowMs));
  const run = await v2.runV2(query, { readRoutes, now: nowMs, discoveryRows, env: { ...CALIBRATION, PLANNER_V2_HOTEL_PREFETCH: 'on' } });
  assert.ok(run.fareBook.calendar > 0, 'calendar cells reached the fare book');
  const legs = run.ranked.flatMap(t => t.legs);
  const calLegs = legs.filter(l => l.source === 'ignav-calendar'), cached = legs.filter(l => l.source === 'travelpayouts-cached');
  assert.ok(calLegs.length > 0, 'a ranked trip uses a calendar leg');
  for (const l of calLegs) { assert.equal(l.calibrated, false); assert.equal(l.observedPriceUsd, 70); }
  for (const l of cached) assert.equal(l.calibrated, true);
});

// --- restricted Nuitee Price Index ----------------------------------------------------------------------------------
test('Price Index: V2 has no Price Index path, and the store loads nothing unless both of its flags are on', async () => {
  const dir = path.join(__dirname, '../../backend/services/domain/planner-v2');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js')))
    assert.ok(!/price-index|priceIndex|PRICE_INDEX/.test(fs.readFileSync(path.join(dir, f), 'utf8')), f + ' must not touch the Price Index');
  let sent = 0; const dynamo = { send: async () => { sent++; return { Items: [] }; } };
  for (const env of [{ FARE_MAP_TABLE: 'tbl' }, { FARE_MAP_TABLE: 'tbl', PRICE_INDEX_STORAGE: 'on' }, { FARE_MAP_TABLE: 'tbl', PRICE_INDEX_PLANNING: 'on' }]) {
    priceIndexStore._internal.reset();
    const map = await priceIndexStore.loadAll({ env, dynamo, fresh: true });
    assert.equal(map.size, 0);
  }
  assert.equal(sent, 0, 'no read without both flags');
});
