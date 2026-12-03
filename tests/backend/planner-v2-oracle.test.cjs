'use strict';
// GV-REC-V2 benchmark harness checks (synthetic world, no network): the oracle is exhaustive and exact, and no
// engine ever shows a trip over the protected budget or outside the customer's constraints.
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../performance/v2-world.cjs');
const O = require('../performance/v2-oracle.cjs');
const B = require('../performance/v2-benchmark.cjs');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');

test('oracle: its exact pruning changes nothing (same feasible count as with no limit on partial costs)', () => {
  const w = W.createWorld({ id: 'oracle-test', origin: 'Toronto (YYZ)', month: '2027-01', cities: 4 });
  const c = { dates: w.days('2027-01').slice(0, 3), minDays: 4, maxDays: 8, maxCities: 2, exactCities: null, limitUsd: 1500, tiers: ['budget', 'standard'] };
  const pruned = O.solve(w, { adults: 1 }, c);
  // Naive count: every trip, priced in full, then filtered.
  let naive = 0; const add = (d, n) => W.iso(Date.parse(d) + n * 864e5);
  const stay = (code, d, n) => Math.min(...c.tiers.map(t => { let s = 0; for (let i = 0; i < n; i++) s += w.hotel(code, add(d, i), t); return s; }));
  const city = code => w.cities.find(x => x.code === code);
  for (const d of c.dates) for (const a of w.codes) for (let na = city(a).minNights; na <= city(a).maxNights; na++) {
    const d1 = add(d, na), base = w.flight(w.origin.code, a, d) + stay(a, d, na);
    if (na >= c.minDays && na <= c.maxDays && base + w.flight(a, w.origin.code, d1) <= c.limitUsd) naive++;
    for (const b of w.codes) if (b !== a) for (let nb = city(b).minNights; nb <= city(b).maxNights; nb++) {
      const days = na + nb; if (days < c.minDays || days > c.maxDays) continue;
      const total = base + w.flight(a, b, d1) + stay(b, d1, nb) + w.flight(b, w.origin.code, add(d1, nb));
      if (total <= c.limitUsd) naive++;
    }
  }
  assert.equal(pruned.feasible, naive);
});

test('benchmark case: no budget violation by any engine; V2 hybrid finds a trip when the market supports one', async () => {
  const k = B.cases().find(x => x.id.startsWith('grid|Toronto (YYZ)|2500|solo'));
  const r = await B.runCase(k, createRanker());
  assert.ok(r.oracle.feasible > 0);
  for (const [name, e] of Object.entries(r.engines)) assert.equal(e.violations, 0, name);
  assert.ok(r.engines['v2-hybrid'].shown >= 1);
});
