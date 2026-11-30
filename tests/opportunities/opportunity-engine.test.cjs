'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../backend/services/domain/opportunities/opportunity-engine');
const S = require('../../backend/services/domain/opportunities/opportunity-catalogue-store');

const DAY = 86400000;
const now = Date.parse('2027-01-01T00:00:00Z');
const iso = d => new Date(now + d * DAY).toISOString().slice(0, 10);
const fare = (o, d, day, usd, extra = {}) => ({ origin: o, destination: d, departureDate: iso(day), priceUsd: usd, source: 'travelpayouts-cached', observedAt: new Date(now - DAY).toISOString(), ...extra });
const city = (code, cc, lat, lon, nightly = 50, extra = {}) => [code, { code, cityId: code.toLowerCase(), name: code, countryCode: cc, region: 'europe', lat, lon, nightlyUsd: nightly, hotelSource: 'price-index', stayMin: 2, stayMax: 10, quality: 0.5, wow: 0.5, ...extra }];
const origin = { homeCode: 'HOM', codes: ['HOM', 'HMA'], countryCode: 'HC', lat: 50, lon: 0 };
const cities = new Map([city('AAA', 'XA', 50, 10), city('BBB', 'XB', 51, 12), city('CCC', 'XC', 49, 14), city('DOM', 'HC', 50, 2), city('FAR', 'XF', 0, 120)]);

function world() {
  return [
    fare('HOM', 'AAA', 20, 100), fare('AAA', 'BBB', 24, 30), fare('BBB', 'HOM', 28, 100),
    fare('BBB', 'CCC', 28, 30), fare('CCC', 'HMA', 31, 100), fare('AAA', 'HOM', 25, 100),
    fare('HOM', 'DOM', 20, 10), fare('DOM', 'AAA', 23, 10),
    fare('AAA', 'FAR', 24, 10), fare('FAR', 'HOM', 28, 10),
    fare('HOM', 'BBB', 3, 50)
  ];
}
const build = (capUsd, opts) => { const idx = E.buildLegIndex(world(), { now }); return { idx, r: E.enumerate({ origin, cities, legIndex: idx, capUsd, now, options: opts }) }; };

test('generates unique 2- and 3-city groups only from real fare legs, abroad, coherent', () => {
  const { r } = build(10000);
  const keys = [...r.groups.keys()].sort();
  assert.deepEqual(keys, ['aaa+bbb', 'aaa+bbb+ccc']);
  // DOM (home country), FAR (too far) and the 3-day-lead departure never appear.
  assert.equal(r.stats.stoppedAtLimit, false);
  const v = r.groups.get('aaa+bbb+ccc').variants.values().next().value;
  assert.deepEqual(v.order, ['AAA', 'BBB', 'CCC']);
  assert.deepEqual(v.nights, [4, 4, 3]);
  assert.equal(v.flightUsd, 260);
  assert.equal(v.hotelUsd, 550);
});

test('branch-and-bound respects the cap', () => {
  const { r } = build(530); // pair = 230 flights + 400 hotels > 530 ... nothing fits
  assert.equal(r.groups.size, 0);
  assert.ok(r.stats.pruned > 0);
  const { r: r2 } = build(630);
  assert.deepEqual([...r2.groups.keys()], ['aaa+bbb']);
});

test('stale and malformed fares are dropped', () => {
  const idx = E.buildLegIndex([fare('HOM', 'AAA', 20, 100, { observedAt: new Date(now - 5 * DAY).toISOString() }), fare('HOM', 'AAA', 21, -1), fare('HOM', 'AAA', 22, 90, { source: 'travelpayouts-month-matrix', observedAt: new Date(now - 5 * DAY).toISOString() })], { now });
  assert.equal(idx.legs, 1); // only the daily row within 7 days
  assert.equal(idx.dropped.stale, 1);
  assert.equal(idx.dropped.invalid, 1);
});

test('flight-quality rules apply when known', () => {
  const f = world(); f[1] = fare('AAA', 'BBB', 24, 30, { stops: 2 });
  const idx = E.buildLegIndex(f, { now });
  const r = E.enumerate({ origin, cities, legIndex: idx, capUsd: 10000, now });
  assert.equal(r.groups.size, 0);
});

test('retrieval keeps the 10% reserve, scales by party and tiers by uncertainty', () => {
  const { r } = build(10000);
  const ratios = { first: Array(9).fill(1.5), between: Array(9).fill(2), home: Array(9).fill(2) };
  const model = E.uncertaintyModel({ ratios });
  const cat = { cities, groups: r.groups, model };
  // pair: flights 230, hotels 400. Solo cached 630 -> needs budget >= 700.
  assert.equal(E.retrieve(cat, { budgetUsd: 699, sizes: [2] }).eligible, 0);
  // Expected price above spendable: hidden by default, available on request.
  assert.equal(E.retrieve(cat, { budgetUsd: 700, sizes: [2] }).eligible, 0);
  const ok = E.retrieve(cat, { budgetUsd: 700, sizes: [2], includeCachedOnly: true });
  assert.equal(ok.eligible, 1);
  assert.equal(ok.page[0].tier, 'cached-only'); // p50 = 150+60+200+400 = 810 > 630
  assert.equal(E.retrieve(cat, { budgetUsd: 900, sizes: [2] }).page[0].tier, 'robust');
  // Couple: flights x2, one room. cached = 460 + 400 = 860 -> budget 956 is just enough.
  assert.equal(E.retrieve(cat, { budgetUsd: 955, adults: 2, sizes: [2], includeCachedOnly: true }).eligible, 0);
  assert.equal(E.retrieve(cat, { budgetUsd: 956, adults: 2, sizes: [2], includeCachedOnly: true }).eligible, 1);
  assert.equal(E.retrieve({ ...cat, model: null }, { budgetUsd: 700, sizes: [2] }).page[0].tier, 'cached-uncalibrated');
});

test('uncertainty model needs enough observations per role', () => {
  assert.equal(E.uncertaintyModel(null), null);
  assert.equal(E.uncertaintyModel({ ratios: { first: [1, 2], between: [1, 2, 3, 4, 5], home: [1, 2, 3, 4, 5] } }), null);
  const m = E.uncertaintyModel({ ratios: { first: [1, 2, 3, 4, 5], between: [1, 2, 3, 4, 5], home: [1, 2, 3, 4, 5] } });
  assert.equal(m.first.p50, 3); assert.equal(m.first.p75, 4);
});

test('shuffle avoids shown groups until exhausted, then restarts the cycle', () => {
  const groups = new Map();
  for (let i = 0; i < 7; i++) {
    const a = 'C' + i + 'A', key = a.toLowerCase() + '+x' + i;
    cities.set(a, city(a, 'Y' + i, 50, 10)[1]); cities.set('X' + i + 'B', city('X' + i + 'B', 'Z' + i, 51, 11)[1]);
    const legs = [{ day: 0, priceUsd: 100 + i }, { day: 3, priceUsd: 10 }, { day: 6, priceUsd: 100 }];
    groups.set(key, { key, id: 'g' + i, size: 2, variants: new Map([[6, { order: [a, 'X' + i + 'B'], legs, nights: [3, 3], hotelUsd: 100, flightUsd: 210 + i, totalNights: 6 }]]) });
  }
  const cat = { cities, groups, model: null }, seen = [], shown = [];
  for (let p = 0; p < 2; p++) { const r = E.retrieve(cat, { budgetUsd: 2000, seen, pageSize: 3 }); assert.equal(r.cycleRestarted, false); for (const s of r.page) { seen.push(s.group.id); shown.push(s.group.id); } }
  assert.equal(new Set(shown).size, 6);
  const r3 = E.retrieve(cat, { budgetUsd: 2000, seen, pageSize: 3 });
  assert.equal(r3.cycleRestarted, true); // only 1 unseen left
  assert.equal(r3.page.length, 3);
});

test('variants keep the cheapest per length, flight-light per length and per month', () => {
  const f = world().concat([fare('HOM', 'AAA', 50, 300), fare('AAA', 'BBB', 54, 30), fare('BBB', 'HOM', 58, 100)]);
  const r = E.enumerate({ origin, cities, legIndex: E.buildLegIndex(f, { now }), capUsd: 10000, now, options: { horizonDays: 90 } });
  const g = r.groups.get('aaa+bbb');
  assert.deepEqual([...g.variants.keys()].sort(), ['f8', 'm2027-01', 'm2027-02', 'n8']);
  assert.equal(g.variants.get('m2027-02').flightUsd, 430);
  assert.equal(g.variants.get('n8').flightUsd, 230);
});

test('Best Use aims at 85-90% of the entered budget', () => {
  assert.deepEqual(E.bestUseBand('85-90').map(x => Math.round(x * 1000) / 1000), [0.944, 1]);
  assert.deepEqual(E.bestUseBand('bad').map(x => Math.round(x * 1000) / 1000), [0.944, 1]);
  const { r } = build(10000);
  const g = r.groups.get('aaa+bbb'), cat = { cities, groups: new Map([['aaa+bbb', g]]), model: null };
  // cached 630: at budget 740 use = 630/666 = 0.946 (in band); at 2000 use = 0.35.
  const inBand = E.scoreGroup(g, { spendUsd: 740 * 0.9, party: E.party({ adults: 1 }) }, cities, null);
  const low = E.scoreGroup(g, { spendUsd: 2000 * 0.9, party: E.party({ adults: 1 }) }, cities, null);
  assert.equal(inBand.parts.utilization, 1);
  assert.ok(low.parts.utilization < 0.1);
  assert.equal(E.retrieve(cat, { budgetUsd: 740 }).page.length, 1);
});
