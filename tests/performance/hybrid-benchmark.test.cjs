'use strict';
// GV-HYBRID-BENCHMARK smoke test: every engine runs one offline search; the market model does not depend on any
// source, and discovery engines can only add estimated legs that the simulated live check prices from the market.
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./hybrid-benchmark.cjs');
const B = require('./recommendation-benchmark.cjs');

test('six engines run offline on one search each and report every metric', async () => {
  B.setOriginCodes(['YTO']);
  const out = {};
  for (const name of Object.keys(H.ENGINES)) out[name] = await H.runCase(name, 'Toronto (YYZ)', 4000, 'couple', new Map());
  assert.deepEqual(Object.keys(out), ['existing', 'week1', 'week1+explore', 'week1+deals', 'week1+calendar', 'hybrid']);
  for (const c of Object.values(out)) for (const k of ['found', 'shown', 'use', 'priceError', 'requests', 'costUsd', 'latencyMs']) assert.ok(k in c, k);
  assert.equal(out.existing.requests.serpapi, 0);
  assert.ok(out.hybrid.requests.serpapi > 0 && out.hybrid.requests.calendarAmortized > 0);
  const s = H.summarise(Object.values(out), null);
  assert.ok(s.latencyP95Ms >= s.latencyP50Ms);
});

test('market truth is source-independent and deterministic', () => {
  assert.equal(H.market('YYZ', 'LIS', '2027-02-10'), H.market('YTO', 'LIS', '2027-02-10'), 'airport and city code are the same market');
  assert.ok(H.market('YTO', 'LIS', '2027-02-10') > 0);
});
