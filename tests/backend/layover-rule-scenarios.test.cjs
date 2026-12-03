'use strict';
// GV-REC-CHECKPOINT-1: targeted offline tests for FARE_MAP_LAYOVER_RULE. The worldwide benchmark only
// simulated direct flights, so the rule never triggered there. These tests feed connecting itineraries
// (boundaries, overnight and time-zone connections, two stops, bad data) through the rule and through
// the full Ignav live-fare path for departures on several continents. Ignav is mocked; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { layoverRule, applyRule, _internal } = require('../../backend/services/domain/live-fares/flight-quality-rule');
const { applyIgnavLiveFares: applyRaw } = require('../../backend/services/domain/live-fares/ignav-live-fares');
const ignav = require('../../backend/services/providers/flights/ignav/ignav');
const applyIgnavLiveFares = (tour, query, options) => applyRaw(tour, query, { ...options, requestGuard: ignav._internal.createGuard() });

const ON = { FARE_MAP_LAYOVER_RULE: 'on' };
const RULE = layoverRule(ON);
const seg = (from, to, dep, arr, durationMinutes) => ({ from, to, departLocal: dep, arriveLocal: arr, durationMinutes });
const fare = (amount, segments, extra = {}) => ({ usableFare: true, partyTotalAmount: amount, currency: 'CAD', stops: segments.length - 1, segments, ...extra });
// One-stop fare whose connection at HUB lasts `minutes`, arriving at HUB at 2027-04-01 10:00.
const connecting = (minutes, amount = 300) => {
  const dep = new Date(Date.UTC(2027, 3, 1, 10, 0) + minutes * 60000).toISOString().slice(0, 16);
  return fare(amount, [seg('AAA', 'HUB', '2027-04-01T07:00', '2027-04-01T10:00'), seg('HUB', 'BBB', dep, '2027-04-03T23:59')]);
};

test('connection boundaries: 4 h exactly is normal, one minute more is rejected, 24 h exactly is a stopover', () => {
  const cases = [[45, 'ok'], [239, 'ok'], [240, 'ok'], [241, 'long-layover'], [600, 'long-layover'], [1439, 'long-layover'], [1440, 'stopover'], [3000, 'stopover']];
  for (const [minutes, verdict] of cases) assert.equal(_internal.check(connecting(minutes), RULE), verdict, `${minutes} min`);
});

test('an overnight connection across midnight is measured correctly', () => {
  const overnight = fare(300, [seg('YVR', 'NRT', '2027-04-01T13:00', '2027-04-02T23:00'), seg('NRT', 'SIN', '2027-04-03T01:30', '2027-04-03T07:30')]);
  assert.deepEqual(_internal.connectionMinutes(overnight).minutes, [150]);
  assert.equal(_internal.check(overnight, RULE), 'ok');
  const overnightLong = fare(300, [seg('YVR', 'NRT', '2027-04-01T13:00', '2027-04-02T22:00'), seg('NRT', 'SIN', '2027-04-03T08:00', '2027-04-03T14:00')]);
  assert.equal(_internal.check(overnightLong, RULE), 'long-layover', '10 h overnight wait');
});

test('local times with UTC offsets: both ends of a connection share the hub clock, so offsets do not distort it', () => {
  const dubai = fare(300, [seg('LHR', 'DXB', '2027-04-01T09:00:00+01:00', '2027-04-01T19:30:00+04:00'), seg('DXB', 'SYD', '2027-04-01T22:15:00+04:00', '2027-04-02T17:00:00+10:00')]);
  assert.deepEqual(_internal.connectionMinutes(dubai).minutes, [165]);
  assert.equal(_internal.check(dubai, RULE), 'ok');
});

test('two stops: rejected by default even with short connections; allowed when FARE_MAP_MAX_STOPS=2', () => {
  const twoStops = fare(280, [seg('MEX', 'IAH', '2027-04-01T06:00', '2027-04-01T08:30'), seg('IAH', 'FRA', '2027-04-01T10:00', '2027-04-02T05:00'), seg('FRA', 'BUD', '2027-04-02T06:30', '2027-04-02T08:00')]);
  assert.equal(_internal.check(twoStops, RULE), 'too-many-stops');
  assert.equal(_internal.check(twoStops, layoverRule({ ...ON, FARE_MAP_MAX_STOPS: '2' })), 'ok');
  const oneLong = { ...twoStops, segments: [twoStops.segments[0], twoStops.segments[1], seg('FRA', 'BUD', '2027-04-02T15:00', '2027-04-02T16:30')] };
  assert.equal(_internal.check(oneLong, layoverRule({ ...ON, FARE_MAP_MAX_STOPS: '2' })), 'long-layover', 'any one long connection rejects the itinerary');
});

test('bad data fails safe: a connection that departs before it arrives is rejected', () => {
  const impossible = fare(150, [seg('SIN', 'HKG', '2027-04-01T08:00', '2027-04-01T12:00'), seg('HKG', 'LAX', '2027-04-01T11:00', '2027-04-01T09:00')]);
  assert.equal(_internal.check(impossible, RULE), 'long-layover');
  const out = applyRule({ ok: true, itineraries: [impossible, connecting(120, 400)] }, RULE);
  assert.equal(out.cheapest.partyTotalAmount, 400);
});

test('unknown connection times across two stops use total minus flying time, per connection', () => {
  const rule2 = layoverRule({ ...ON, FARE_MAP_MAX_STOPS: '2' });
  const segs = [seg('SYD', 'SIN', null, null, 480), seg('SIN', 'DXB', null, null, 450), seg('DXB', 'LHR', null, null, 420)];
  const within = fare(500, segs, { durationMinutes: 480 + 450 + 420 + 2 * 200 });
  const beyond = fare(500, segs, { durationMinutes: 480 + 450 + 420 + 2 * 250 });
  assert.equal(_internal.check(within, rule2), 'ok');
  assert.equal(_internal.check(beyond, rule2), 'long-layover');
  assert.equal(_internal.check(fare(500, segs), rule2), 'ok', 'no times and no total: only the stop count can be judged');
});

test('direct premium boundary: exactly 15% dearer keeps the direct flight; any more takes the connection', () => {
  const via = connecting(120, 400);
  const at = fare(460, [seg('AAA', 'BBB', '2027-04-01T08:00', '2027-04-01T14:00')]);
  const over = { ...at, partyTotalAmount: 460.01 };
  assert.equal(applyRule({ ok: true, itineraries: [via, at] }, RULE).cheapest, at);
  assert.equal(applyRule({ ok: true, itineraries: [via, over] }, RULE).cheapest, via);
  assert.equal(applyRule({ ok: true, itineraries: [via, over] }, layoverRule({ ...ON, FARE_MAP_DIRECT_PREMIUM_PCT: '0' })).cheapest, via);
});

test('stopover opportunities: at most three per leg, cheapest first; unusable fares are ignored', () => {
  const stops = [3000, 2000, 1800, 1500].map((m, i) => connecting(m, 100 + i));
  const unusable = { ...connecting(60, 50), usableFare: false };
  const out = applyRule({ ok: true, itineraries: [...stops, unusable, connecting(60, 500)] }, RULE);
  assert.equal(out.cheapest.partyTotalAmount, 500);
  assert.equal(out.layoverRule.rejected.stopover, 4);
  assert.deepEqual(out.layoverRule.stopoverOpportunities.map(o => o.price), [100, 101, 102]);
  assert.ok(out.layoverRule.stopoverOpportunities.every(o => o.airport === 'HUB' && o.sameTicket === true));
});

// Full live-fare path for round trips from several continents. Each leg offers three itineraries:
// a cheap one with a long layover (rule rejects), a 24 h+ stopover, and a dearer short connection.
const ROUTES = [['SYD', 'LHR', 'SIN'], ['DXB', 'JFK', 'AMS'], ['MEX', 'MAD', 'MIA'], ['SIN', 'LAX', 'NRT'], ['LHR', 'YVR', 'KEF']];
const node = code => ({ airportCode: code, code, city: code });
const roundTrip = (o, d) => ({
  estimatedTotalUsd: 3000,
  legs: [
    { mode: 'flight', transportType: 'flight', from: node(o), to: node(d), departureDate: '2027-05-03', estimatedTransportUsd: 900, estimatedFlightUsd: 900 },
    { mode: 'flight', transportType: 'flight', from: node(d), to: node(o), departureDate: '2027-05-10', estimatedTransportUsd: 900, estimatedFlightUsd: 900 }
  ],
  stops: [{ city: d, hotel: { estimatedStayUsd: 700 } }]
});
function connectingFetch(hub) {
  const calls = [];
  const it = (id, amount, segs) => ({ ignav_id: id, price: { amount, currency: 'CAD', status: 'verified' }, outbound: { carrier: 'X', segments: segs } });
  const s = (from, to, dep, arr) => ({ marketing_carrier_code: 'XX', flight_number: '1', departure: { airport: from, local_time: `${dep}:00` }, arrival: { airport: to, local_time: `${arr}:00` } });
  const fn = async (url, init) => {
    const b = JSON.parse(init.body); calls.push(b);
    const d = b.departure_date, o = b.origin, t = b.destination;
    const plus = n => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
    return { ok: true, status: 200, text: async () => JSON.stringify({ observed_at: new Date().toISOString(), itineraries: [
      it(`long${o}${t}`, 700, [s(o, hub, `${d}T06:00`, `${d}T12:00`), s(hub, t, `${d}T20:00`, `${plus(1)}T06:00`)]),
      it(`stop${o}${t}`, 650, [s(o, hub, `${d}T06:00`, `${d}T12:00`), s(hub, t, `${plus(2)}T09:00`, `${plus(2)}T19:00`)]),
      it(`short${o}${t}`, 900, [s(o, hub, `${d}T06:00`, `${d}T12:00`), s(hub, t, `${d}T14:30`, `${plus(1)}T01:00`)])
    ] }) };
  };
  fn.calls = calls;
  return fn;
}
const ENV = { ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'test-not-real' };

for (const [o, d, hub] of ROUTES) {
  test(`live-fare path ${o} -> ${d} via ${hub}: rule off keeps the cheapest; rule on picks the short connection, flags the stopover, same requests`, async () => {
    const query = { currency: 'CAD', budget: '6000', adults: '1', origin: o };
    const offFetch = connectingFetch(hub);
    const off = await applyIgnavLiveFares(roundTrip(o, d), query, { env: ENV, fetchFn: offFetch });
    assert.equal(off.summary.applied, true, JSON.stringify(off.summary));
    assert.deepEqual(off.tour.legs.map(l => l.providerDateEvidence.providerPartyTotalAmount), [650, 650], 'without the rule the cheapest (a 45 h stopover) is used');

    const onFetch = connectingFetch(hub);
    const on = await applyIgnavLiveFares(roundTrip(o, d), query, { env: { ...ENV, ...ON }, fetchFn: onFetch });
    assert.equal(on.summary.applied, true, JSON.stringify(on.summary));
    assert.equal(onFetch.calls.length, offFetch.calls.length, 'no extra provider request');
    assert.deepEqual(on.tour.legs.map(l => l.providerDateEvidence.providerPartyTotalAmount), [900, 900]);
    assert.equal(on.summary.stopoverOpportunities.length, 2);
    assert.deepEqual(on.summary.stopoverOpportunities.map(x => [x.airport, x.origin, x.destination]), [[hub, o, d], [hub, d, o]]);
    assert.ok(on.summary.stopoverOpportunities.every(x => x.hours === 45 && x.price === 650));
  });
}

test('live-fare path: when every itinerary breaks the rule the leg keeps its estimate and says why', async () => {
  const fetchFn = async (url, init) => {
    const b = JSON.parse(init.body), d = b.departure_date;
    const seg2 = (from, to, dep, arr) => ({ marketing_carrier_code: 'XX', flight_number: '1', departure: { airport: from, local_time: `${d}T${dep}:00` }, arrival: { airport: to, local_time: `${d}T${arr}:00` } });
    return { ok: true, status: 200, text: async () => JSON.stringify({ observed_at: new Date().toISOString(), itineraries: [
      { ignav_id: 'x1', price: { amount: 500, currency: 'CAD', status: 'verified' }, outbound: { carrier: 'X', segments: [seg2(b.origin, 'HUB', '01:00', '03:00'), seg2('HUB', b.destination, '13:00', '20:00')] } }
    ] }) };
  };
  const r = await applyIgnavLiveFares(roundTrip('SIN', 'LAX'), { currency: 'CAD', budget: '6000', adults: '1', origin: 'SIN' }, { env: { ...ENV, ...ON }, fetchFn });
  assert.equal(r.summary.applied, false);
  assert.ok(r.summary.failedLegs.length > 0 && r.summary.failedLegs.every(l => l.reason === 'no-fare-within-layover-rule'), JSON.stringify(r.summary.failedLegs));
  assert.equal(r.summary.stopoverOpportunities, undefined);
});
