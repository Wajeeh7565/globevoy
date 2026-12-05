'use strict';
// GV-REC-V2-V49 task C: the accommodation coverage audit counts evidence by kind and never outputs a price.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { audit, slug } = require('../../ops/nuitee/accommodation-coverage-audit.cjs');

const repo = path.resolve(__dirname, '../..');
const NOW = Date.parse('2026-12-04T12:00:00Z');

test('slug builds the registry city id shape from a name and a country', () => {
  assert.equal(slug('São Paulo', 'BR'), 'sao-paulo-br');
  assert.equal(slug('Washington, D.C.', 'US'), 'washington-d-c-us');
});

test('counts summaries by identity and expiry, and outputs no price field', () => {
  const snapshot = {
    priceIndex: [
      { cityId: 'lisbon-pt', source: 'nuitee-prices-hotels', goodHotelMedianUsd: 111, medianUsd: 99, modelUsd: 100, levelRatio: 1.1, collectedAt: '2026-11-27T11:40:00Z' },
      { cityId: 'not-a-city-zz', source: 'nuitee-prices-hotels', goodHotelMedianUsd: null, medianUsd: 50, modelUsd: 60, levelRatio: 0.8, collectedAt: '2026-10-01T00:00:00Z' }
    ],
    memory: [['lisbon_pt', { ratio: 1.2, n: 3 }]]
  };
  const out = audit({ repo, snapshot, classes: { per: [] }, reconcile: { noFare: [], withoutReturn: [], withReturn: [] }, flags: null, nowMs: NOW, retentionDays: 35 });
  assert.equal(out.priceIndex.rows, 2);
  assert.equal(out.priceIndex.distinctCityIds, 2);
  assert.equal(out.priceIndex.unexpiredAtEvidenceTime, 1);
  assert.equal(out.priceIndex.matchNothingInRegistry, 1);
  assert.equal(out.priceIndex.withGoodHotelLevel, 1);
  assert.equal(out.liveMemoryCities, 1);
  const text = JSON.stringify(out);
  for (const field of ['goodHotelMedianUsd', 'medianUsd', 'modelUsd', 'levelRatio', 'ratio', '111', '99']) assert.ok(!text.includes(`"${field}"`) && !text.includes(`:${field}`), field);
});
