'use strict';
// GV-PRICE-INDEX-001: Price Index client, US$2 monthly cap, summaries, optional storage,
// collector. Offline: mocked HTTP and DynamoDB, Barcelona-shaped test inputs.
const test = require('node:test');
const assert = require('node:assert/strict');
const client = require('../../backend/services/providers/stays/nuitee/nuitee-price-index');
const budget = require('../../backend/services/domain/pricing/hotel-price-index/budget');
const summary = require('../../backend/services/domain/pricing/hotel-price-index/summary');
const store = require('../../backend/services/domain/pricing/hotel-price-index/store');
const collector = require('../../backend/services/domain/pricing/hotel-price-index/collector');
const F = require('./fixtures/price-index-fixture.cjs');

const fx = F.build();
const asAnswer = body => ({ ok: true, kind: 'hotels', data: body.data.map(h => ({ hotelId: h.hotelId, prices: h.prices.map(p => ({ day: p.day, usd: p.avgPriceUsd })) })) });
const http = (status, body, seen) => async (url, init) => { if (seen) seen.push({ url, init }); return { status, text: async () => JSON.stringify(body) }; };
const ENV = { FARE_MAP_TABLE: 'globevoy-fare-map-test' };

// A fake DynamoDB that honours the conditional ADD the way DynamoDB does.
function fakeDynamo() {
  const items = new Map(), calls = [];
  return { items, calls, async send(cmd) {
    const name = cmd.constructor.name, i = cmd.input; calls.push(name);
    const k = i.Key ? i.Key.pk.S + '|' + i.Key.sk.S : i.Item.pk.S + '|' + i.Item.sk.S;
    if (name === 'UpdateItemCommand') {
      const cur = Number(items.get(k)?.calls?.N || 0), cap = Number(i.ExpressionAttributeValues[':cap'].N);
      if (items.has(k) && !(cur < cap)) { const e = new Error('cond'); e.name = 'ConditionalCheckFailedException'; throw e; }
      items.set(k, { calls: { N: String(cur + 1) } }); return { Attributes: { calls: { N: String(cur + 1) } } };
    }
    if (name === 'PutItemCommand') { items.set(k, i.Item); return {}; }
    if (name === 'GetItemCommand') return { Item: items.get(k) };
    throw new Error('unexpected ' + name);
  } };
}

const NOLIMIT = () => require('../../backend/services/providers/stays/nuitee/nuitee-price-index').createLimiter({ sleep: async () => {} });
const D = n => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);

test('client: rate limit is 10 requests per 60 s; the 11th waits instead of being dropped', async () => {
  let now = 0; const waits = [];
  const lim = client.createLimiter({ clock: () => now, sleep: async ms => { waits.push(ms); now += ms; } });
  for (let i = 0; i < 10; i++) { await lim.wait(); now += 100; }
  assert.equal(waits.length, 0);
  await lim.wait();
  assert.equal(waits.length, 1);
  assert.ok(now >= 60000, 'the 11th request waits until the first one is 60 s old');
  assert.deepEqual(client.RATE, { max: 10, windowMs: 60000 });
});

test('client: rolling six-month horizon; past and far-future dates are clamped or refused', async () => {
  const now = Date.parse('2026-11-25T12:00:00Z');
  assert.deepEqual(client.horizon(null, null, now), { fromDate: '2026-11-25', toDate: '2027-05-26' });
  assert.deepEqual(client.horizon('2026-01-01', '2028-01-01', now), { fromDate: '2026-11-25', toDate: '2027-05-26' });
  assert.equal(client.horizon('2027-06-01', '2027-07-01', now), null);
  assert.equal(client.HORIZON_DAYS, 183);
  const seen = [];
  const r = await client.city({ countryCode: 'ES', cityName: 'Barcelona', from: '2027-08-01', to: '2027-09-01' }, { apiKey: 'sand_x', clock: () => now, fetchFn: http(200, {}, seen) });
  assert.equal(r.reason, 'outside-six-month-horizon'); assert.equal(seen.length, 0);
});

test('budget: 100 requests (US$2) a month is the hard cap; env can only lower it', () => {
  assert.equal(budget.HARD_CAP, 100);
  assert.equal(budget.HARD_CAP * budget.PRICE_PER_REQUEST_USD, 2);
  assert.equal(budget.capFrom({}), 100);
  assert.equal(budget.capFrom({ PRICE_INDEX_MONTHLY_REQUEST_CAP: '3' }), 3);
  assert.equal(budget.capFrom({ PRICE_INDEX_MONTHLY_REQUEST_CAP: '5000' }), 100, 'cannot raise above US$2');
  assert.equal(budget.capFrom({ PRICE_INDEX_MONTHLY_REQUEST_CAP: '0' }), 0);
});

test('budget: shared DynamoDB counter stops at the cap even with two collectors at once; fails closed', async () => {
  const db = fakeDynamo(), clock = () => Date.parse('2027-01-15T00:00:00Z');
  const a = budget.dynamoBudget({ env: { ...ENV, PRICE_INDEX_MONTHLY_REQUEST_CAP: '5' }, dynamo: db, clock });
  const b = budget.dynamoBudget({ env: { ...ENV, PRICE_INDEX_MONTHLY_REQUEST_CAP: '5' }, dynamo: db, clock });
  const res = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).reserve()));
  assert.equal(res.filter(r => r.ok).length, 5);
  assert.ok(res.filter(r => !r.ok).every(r => r.reason === 'monthly-cap-reached'));
  assert.ok(db.items.has('PI#budget|2027-01'));
  const next = budget.dynamoBudget({ env: { ...ENV, PRICE_INDEX_MONTHLY_REQUEST_CAP: '5' }, dynamo: db, clock: () => Date.parse('2027-02-01T00:00:00Z') });
  assert.equal((await next.reserve()).ok, true, 'a new month starts a new count');
  const broken = budget.dynamoBudget({ env: ENV, dynamo: { send: async () => { throw new Error('down'); } } });
  assert.equal((await broken.reserve()).reason, 'budget-store-unavailable');
  assert.equal((await budget.dynamoBudget({ env: {} }).reserve()).reason, 'budget-table-not-configured');
});

test('summary: the Barcelona-shaped data becomes a small city summary with the season shape', () => {
  const n = fx.hotels.data.reduce((s, h) => s + h.prices.length, 0);
  assert.equal(n, F.TARGET_PRICES);
  const s = summary.fromHotels('barcelona-es', asAnswer(fx.hotels));
  assert.equal(s.days, F.DAYS);
  assert.ok(s.coverage > 0.99, 'every day has at least 5 hotels');
  assert.ok(s.p25.every((v, i) => v == null || v <= s.p50[i]));
  assert.ok(Buffer.byteLength(JSON.stringify(s)) < 6 * 1024, 'small: at most two 4 KB reads');
  assert.ok(s.stay[3] && s.stayCoverage[7] < s.stayCoverage[3], 'complete stays recorded; longer stays have fewer hotels with every night');
  assert.ok(summary.seasonality(s, '2026-12-30', 3) > 1.25, 'New Year is expensive');
  assert.ok(summary.seasonality(s, '2027-01-19', 3) < 0.95, 'mid-January is cheap');
  assert.equal(summary.seasonality(s, '2028-01-01', 3), null, 'outside the data: no guess');
  assert.equal(JSON.stringify(s).includes('lpbcn'), false, 'no hotel IDs in the summary');
});

test('collector: off by default, so no request is ever sent', async () => {
  let sent = 0;
  const r = await collector.run({ cities: [{ cityId: 'barcelona-es', countryCode: 'ES', cityName: 'Barcelona' }] }, { env: ENV, fetchFn: async () => { sent++; return { status: 200, text: async () => '{}' }; }, apiKey: 'sand_x' });
  assert.equal(r.reason, 'collection-off'); assert.equal(sent, 0);
});

test('representative sample: 50 hotels across affordable, mid, upper-mid and high bands', () => {
  const { sampleHotels } = require('../../backend/services/domain/pricing/hotel-price-index/hotel-sample');
  const cand = Array.from({ length: 300 }, (_, i) => ({ id: 'h' + i, stars: 1 + (i % 5), rating: 6 + (i % 4), reviews: i }));
  const s = sampleHotels(cand);
  assert.equal(s.hotelIds.length, 50);
  assert.deepEqual(s.mix, { affordable: 8, mid: 18, 'upper-mid': 17, high: 7 });
  const few = sampleHotels([...cand.filter(h => h.stars === 3).slice(0, 60), ...cand.filter(h => h.stars === 5).slice(0, 2)]);
  assert.equal(few.hotelIds.length, 50, 'a thin band lends its places to the others');
  assert.equal(fx.hotels.data.length, 50); assert.ok(Object.values(fx.mix).every(v => v > 0), 'the test inputs use the same sampler');
});

test('design study loads a real file when given one, and reports no accuracy from it', () => {
  const { execFileSync } = require('node:child_process');
  const fs = require('fs'), os = require('os'), path = require('path');
  const file = path.join(os.tmpdir(), 'pi-real-' + process.pid + '.json');
  fs.writeFileSync(file, JSON.stringify({ data: fx.hotels.data.slice(0, 12) }));
  const out = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, '../performance/price-index-design-study.cjs'), '--json', '--fixture', file], { encoding: 'utf8' }));
  fs.unlinkSync(file);
  assert.equal(out.dataset.hotels, 12, 'used the file, not the generator');
  assert.equal(out.syntheticPlanningAccuracy, null);
  assert.match(out.livePricingAccuracy, /NOT MEASURED/);
  assert.ok(out.completeStays['3'].stays > 0);
});

test('price-basis comparison: finds which live price (taxes, occupancy) the index matches', () => {
  const A = require('../../backend/services/domain/pricing/hotel-price-index/analysis');
  // index = live 1-adult price before taxes
  const rows = [100, 120, 90, 150, 200].map((p, i) => ({ hotelId: 'h' + i, checkin: '2027-01-0' + (i + 1), nights: 1, index: p, live: { 1: { total: p * 1.1, includedTaxes: p * 0.1 }, 2: { total: p * 1.35, includedTaxes: p * 0.12 } } }));
  const r = A.compareBasis(rows);
  assert.equal(r.closest, '1 adult, before taxes');
  assert.equal(r.bases['1 adult, before taxes'].medianRatio, 1);
  assert.equal(A.compareBasis([]).closest, null);
});
