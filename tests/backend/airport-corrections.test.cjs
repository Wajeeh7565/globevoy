'use strict';
// GV-REC-V2-V50 (Task C): primary physical airports and collection identities.
const test = require('node:test'), assert = require('node:assert/strict');
const graph = require('../../backend/services/domain/routing/global-route-graph');
const I = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
const { AIRPORT_CORRECTIONS } = require('../../backend/services/domain/routing/airport-corrections');
const plan = require('../../ops/planner-v2/calendar-plan/calendar-gap-plan.cjs');
const all = I.rows(), eligible = all.filter(I.eligible), byId = new Map(all.map(r => [r.unifiedRegistry?.cityId, r]));
const stopAirport = r => graph._internal.destinationRecord(r, 4)?.airportCode;
const withEnv = (env, fn) => { const old = process.env.ROUTE_AIRPORT_CORRECTIONS; process.env.ROUTE_AIRPORT_CORRECTIONS = env; try { return fn(); } finally { if (old === undefined) delete process.env.ROUTE_AIRPORT_CORRECTIONS; else process.env.ROUTE_AIRPORT_CORRECTIONS = old; } };

test('every correction is one of the city\'s own airports and documents the current catalogue value', () => {
  for (const [cityId, c] of Object.entries(AIRPORT_CORRECTIONS)) {
    const row = byId.get(cityId);
    assert.ok(row, `${cityId} exists`);
    assert.ok((row.flightableAirportCodes || []).includes(c.airport), `${c.airport} is a flightable airport of ${cityId}`);
    assert.ok(row.unifiedRegistry.origin.airportCodes.includes(c.airport), `${c.airport} is a registry airport of ${cityId}`);
    assert.equal(row.primaryAirportCode, c.from, `${cityId}: the catalogue still says ${c.from}`);
    assert.ok(row.unifiedRegistry.origin.airportCodes.includes(c.from), 'the replaced airport stays listed (physical airports are preserved)');
    assert.ok(c.reason.length > 20);
  }
});

test('trip stops use the corrected airport; the market code (fare key) is unchanged', () => {
  for (const [cityId, c] of Object.entries(AIRPORT_CORRECTIONS)) {
    const row = byId.get(cityId);
    assert.equal(stopAirport(row), c.airport, cityId);
  }
  assert.equal(I.code(byId.get('beijing-cn')), 'PEK');
  assert.equal(I.code(byId.get('rome-it')), 'ROM');
  assert.equal(I.code(byId.get('orlando-us')), 'ORL');
});

test('rollback restores the catalogue airport, and every other city is unchanged', () => {
  const on = new Map(all.map(r => [r.unifiedRegistry?.cityId, stopAirport(r)]));
  const off = withEnv('off', () => new Map(all.map(r => [r.unifiedRegistry?.cityId, stopAirport(r)])));
  let others = 0;
  for (const [id, a] of on) {
    if (AIRPORT_CORRECTIONS[id]) { assert.equal(off.get(id), AIRPORT_CORRECTIONS[id].from, id); continue; }
    assert.equal(a, off.get(id), id); others++;
  }
  assert.ok(others > 900);
});

test('no eligible city is sent to an airport without airline service', () => {
  for (const r of eligible) assert.ok(!plan.NO_AIRLINE_SERVICE.has(stopAirport(r)), `${r.unifiedRegistry.cityId} -> ${stopAirport(r)}`);
});

test('calendar manifest: shared corrections, one request per market and airport, no closed airports', () => {
  assert.equal(plan.requestAirport({ cityId: 'beijing-cn', market: 'PEK', preferredAirport: 'NAY', airports: ['PEK', 'PKX', 'NAY'] }).airport, 'PEK');
  assert.equal(plan.requestAirport({ cityId: 'chengdu-cn', market: 'TFU', preferredAirport: 'CTU', airports: ['CTU', 'TFU'] }).airport, 'TFU');
  assert.equal(plan.requestAirport({ market: 'MIL', preferredAirport: 'BGY', airports: ['BGY', 'LIN', 'MXP'] }).airport, 'MXP', 'markets without a cityId use the same table');
  const m = (market, cityId, airports, preferredAirport = airports[0]) => ({ market, cityId, airports, preferredAirport, name: cityId, country: 'US', lat: 35, lon: -78 });
  const p = plan.buildPlan({ origin: 'YTO', originAirport: 'YYZ', months: ['2027-01'], nowMs: Date.parse('2026-12-05T00:00:00Z'), evidence: {},
    markets: [m('RDU', 'durham-us', ['RDU']), m('RDU', 'raleigh-us', ['RDU']), m('DTT', 'detroit-us', ['DTW', 'DET', 'YIP'], 'DET'), m('XXA', 'x-a', ['NAY'])] });
  const jobs = [...p.jobs.gaps, ...p.jobs.checkStore, ...p.jobs.tpUpgrades, ...p.jobs.intercity];
  const asked = new Set(jobs.flatMap(j => [j.from, j.to]));
  assert.deepEqual(p.markets.skipped.map(s => s.reason).sort(), ['duplicate-market-code', 'no-airline-service']);
  assert.equal(p.markets.total, 2);
  assert.ok(!asked.has('DET') && !asked.has('NAY') && !asked.has('YIP'));
  assert.ok(asked.has('DTW') && asked.has('RDU'));
});

test('shared market codes resolve to one city in both engines (Durham and Raleigh on RDU)', () => {
  const owners = eligible.filter(r => I.code(r) === 'RDU').map(r => r.unifiedRegistry.cityId);
  assert.deepEqual(owners.sort(), ['durham-us', 'raleigh-us'], 'both are eligible: an owner decision is recorded in the V50 report');
  const v1 = new Map(); for (const r of eligible) if (!v1.has(I.code(r))) v1.set(I.code(r), r.unifiedRegistry.cityId);
  const v2 = require('../../backend/services/domain/planner-v2/city-catalogue').catalogue({}).filter(c => c.code === 'RDU').map(c => c.cityId);
  assert.equal(v2.length, 1);
  assert.equal(v1.get('RDU'), v2[0], 'both engines pick the same city');
});
