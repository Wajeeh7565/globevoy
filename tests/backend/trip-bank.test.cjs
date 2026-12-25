'use strict';
// GV-REC-BREAKTHROUGH-010: trip bank prototype (FARE_MAP_TRIP_BANK, off by default). No supplier is called here.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const D = '../../backend/services/domain/';
const bank = require(D + 'trip-bank/trip-bank'), store = require(D + 'opportunities/opportunity-catalogue-store'), source = require(D + 'opportunities/opportunity-candidate-source');

const NOW = Date.parse('2026-12-23T06:00:00Z'), DAY = 86400000;
const origin = { label: 'Toronto (YYZ)', homeCode: 'YTO', codes: ['YTO', 'YYZ'], countryCode: 'CA', lat: 43.65, lon: -79.38 };
const city = (code, name, countryCode, lat, lon) => ({ code, cityId: name.toLowerCase() + '-' + countryCode.toLowerCase(), name, countryCode, region: 'europe', lat, lon, nightlyUsd: 80, stayMin: 3, stayMax: 6, quality: 0.8, wow: 0.8 });
const cities = new Map([city('LIS', 'Lisbon', 'PT', 38.77, -9.13), city('MAD', 'Madrid', 'ES', 40.47, -3.56), city('OPO', 'Porto', 'PT', 41.24, -8.68), city('AGP', 'Malaga', 'ES', 36.67, -4.49)].map(c => [c.code, c]));
const day = n => new Date(Date.parse('2027-02-01T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const fares = []; const at = new Date(NOW - DAY).toISOString();
for (let d = 0; d < 28; d++) for (const a of cities.keys()) {
  fares.push({ from: 'YTO', to: a, date: day(d), priceUsd: 300, observedAt: at, source: 'ignav-calendar' }, { from: a, to: 'YTO', date: day(d), priceUsd: 280, observedAt: at, source: 'ignav-calendar' });
  for (const b of cities.keys()) if (a !== b) fares.push({ from: a, to: b, date: day(d), priceUsd: 40, observedAt: at, source: 'ignav-calendar' });
}
const needs = [{ month: '2027-02', budgetUsd: 2200, adults: 1 }, { month: '2027-02', budgetUsd: 3000, adults: 1 }];
const run = (over = {}) => bank.build({ origin, cities, fares, needs, now: NOW,
  checkLeg: async l => ({ priceUsd: l.from === 'YTO' || l.to === 'YTO' ? 310 : 45, stops: 0, arrives: l.from === 'YTO' ? new Date(Date.parse(l.date) + DAY).toISOString().slice(0, 10) : l.date, observedAt: new Date(NOW).toISOString() }),
  checkStay: async s => ({ usd: 83.21 * s.nights }), ...over });

const rollout = require(D + 'trip-bank/rollout');
test('off by default', () => { assert.equal(rollout.settings({}).on, false); assert.equal(rollout.settings({ FARE_MAP_TRIP_BANK: 'on' }).on, true); assert.equal(rollout.settings({ FARE_MAP_TRIP_BANK: 'on' }).percent, 0, 'on alone reaches nobody'); });

test('only trips whose flights and stays were checked and fitted are banked, within the request budget', async () => {
  const legs = [], r = await run({ options: { flightRequests: 25 }, checkLeg: async l => { legs.push(l.from + l.to + l.date); return { priceUsd: l.from === 'YTO' || l.to === 'YTO' ? 310 : 45, stops: 0, arrives: l.date, observedAt: new Date(NOW).toISOString() }; } });
  assert.ok(r.groups.size > 0); assert.ok(legs.length <= 25); assert.equal(new Set(legs).size, legs.length, 'one flight is never paid for twice in a run');
  for (const g of r.groups.values()) for (const v of g.variants.values()) {
    for (const l of v.legs) assert.ok([310, 45].includes(l.priceUsd), 'the stored price is the live one');
    assert.ok(v.fits.length);
  }
  const none = await run({ checkLeg: async () => ({ priceUsd: 5000, stops: 0, observedAt: new Date(NOW).toISOString() }) });
  assert.equal(none.groups.size, 0, 'nothing is banked when live prices do not fit');
  const silent = await run({ options: { flightRequests: 10 }, checkLeg: async () => ({ retry: true }) });
  assert.equal(silent.groups.size, 0, 'no answer is never a pass');
});

test('no hotel rate reaches the stored bank', async () => {
  const r = await run(), s = store.serialize({ origin, cities: r.cities, groups: r.groups, model: null, stats: {}, inputs: {}, now: NOW });
  const text = JSON.stringify([s.manifest, require('node:zlib').gunzipSync(Buffer.concat(s.chunks)).toString('utf8')]);
  for (let n = 2; n <= 10; n++) assert.equal(text.includes(String(Math.round(83.21 * n * 100) / 100)), false);
  assert.equal(text.includes('83.21'), false);
});

test('stays are checked from the day the flight lands, and comfort rules use the real arrival', async () => {
  const seen = []; const r = await run({ checkStay: async s => { seen.push(s); return { usd: 80 * s.nights }; } });
  assert.ok(seen.length); assert.ok(r.report.passed > 0);
  for (const g of r.groups.values()) for (const v of g.variants.values()) {
    const first = cities.get(v.order[0]).cityId, landed = new Date((v.legs[0].day + 1) * DAY).toISOString().slice(0, 10);
    assert.ok(seen.some(s => s.city.cityId === first && s.checkin === landed && s.nights === v.nights[0] - 1));
  }
});

test('a request only gets trips that passed for its party, month and budget, and that are still fresh', async () => {
  const r = await run(), kept = store.serialize({ origin, cities: r.cities, groups: r.groups, model: null, stats: {}, inputs: {}, now: NOW });
  const b = store.deserialize(kept.manifest, kept.chunks, { now: NOW + 3600000 }), ask = o => bank.forRequest(b, { month: '2027-02', budgetUsd: 3000, adults: 1, now: NOW + 3600000, ...o });
  assert.ok(ask({}).groups.size > 0);
  for (const o of [{ adults: 2 }, { month: '2027-03' }, { budgetUsd: 900 }, { now: NOW + 40 * 3600000 }]) assert.equal(ask(o), null);
  const load = bank.loader(async () => b), at = { budgetUsd: 3000, adults: 1, now: NOW + 3600000 };
  assert.ok(await load('Toronto (YYZ)', { month: '2027-02' }, at));
  assert.equal(await load('Toronto (YYZ)', { departureDate: '2027-02-03' }, at), null, 'exact dates keep the normal search');
  assert.equal(await load('Toronto (YYZ)', { month: '2027-02', children: '1' }, at), null);
});

test('without a matching bank the normal search answer is returned untouched', async () => {
  const base = { requested: { usableTripBudgetUsd: 1000 }, pool: [{ tourId: 'a' }], tours: [], diagnostics: {} };
  const r = await source.search({ origin: 'Toronto (YYZ)', month: '2027-02' }, {}, { env: {}, optimizer: { search: async () => base, _internal: {} }, loadCatalogue: bank.loader(async () => null) });
  assert.deepEqual(r.pool, base.pool); assert.equal(r.diagnostics.opportunityCatalogue.used, false);
});

test('the ticket-shape test stays within its cap, asks each trip both ways and stops when refused', async () => {
  const t = require('../../ops/trip-bank/ticket-shape-test.cjs'), lines = [];
  assert.equal(t.requests, t.CAP);
  const sent = await t.run({ key: 'k', write: l => lines.push(l), send: async u => ({ ok: true, status: 200, json: async () => ({ itineraries: [{ ignav_id: 'secret-id', price: { amount: u.endsWith('/search') ? 700 : 300, currency: 'CAD' } }] }) }) });
  assert.equal(sent, 96); assert.equal(lines.length, 24);
  assert.equal(JSON.parse(lines[0]).saving, 0.222); assert.equal(lines.join().includes('secret-id'), false);
  await assert.rejects(t.run({ key: 'k', write: () => {}, send: async () => ({ ok: false, status: 429 }) }), /refused/);
});

test('only the search entry reads the setting, and live checks do not', () => {
  const root = path.resolve(__dirname, '../../backend/services'), hits = [];
  const walk = d => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.js$/.test(f.name) && /env\.FARE_MAP_TRIP_BANK\b/.test(fs.readFileSync(p, 'utf8'))) hits.push(f.name); } };
  walk(root); assert.deepEqual(hits.sort(), ['rollout.js']); // GV-TRIP-BANK-PROD-001: rollout.js alone decides
});

test('what the traveller enjoys orders banked trips, and an unknown city or theme changes nothing', () => {
  const { themeScore } = require(D + 'opportunities/opportunity-world');
  assert.ok(themeScore('lisbon-pt', 'food') > 0); assert.equal(themeScore('nowhere', 'food'), 0); assert.equal(themeScore('lisbon-pt', 'constructor-x'), 0);
});

test('the builder\'s supplier questions: one request each, main airport, no identifiers', async () => {
  const { checkLeg, checkStay } = require('../../ops/trip-bank/checks.cjs'), { pretend } = require('../../ops/live/paired-staging/engine.cjs');
  const asked = [], send = name => async (u, i) => { asked.push(JSON.parse(i.body)); return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(pretend(name, JSON.parse(i.body), 300)) }; };
  const leg = await checkLeg({ from: 'YTO', to: 'LON', date: '2099-02-04' }, { env: {}, key: 'k', fetch: send('ignav') });
  assert.equal(asked.length, 1); assert.equal(asked[0].origin, 'YYZ'); assert.equal(asked[0].destination, 'LHR'); assert.ok(leg.priceUsd > 0); assert.match(leg.arrives, /^2099-02-0/);
  const stay = await checkStay({ city: 'Lisbon', country: 'PT', checkin: '2099-02-05', nights: 4, adults: 2 }, { env: {}, key: 'prod_x', fetch: send('nuitee') });
  assert.equal(asked.length, 2); assert.deepEqual(Object.keys(stay).sort(), ['sent', 'usd']); assert.equal(/lp1|dry/.test(JSON.stringify([leg, stay])), false);
});

test('practice mode cannot reach the network and live mode is closed without an end time', async () => {
  const { handler } = require('../../ops/live/paired-staging/handler.cjs'), before = globalThis.fetch; let real = 0; const own = async () => { real++; throw Error('network'); }; globalThis.fetch = own;
  const os = require('node:os'), file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gv-bank-')), 'settings.json'); fs.writeFileSync(file, '{}');
  try {
    const ask = x => handler({ test: 'GV-008', settings: file, ...x }), leg = { from: 'YYZ', to: 'LIS', date: '2099-02-04' };
    assert.equal((await ask({ mode: 'check-dry', leg })).ok, true); assert.equal(globalThis.fetch, own);
    assert.deepEqual(await ask({ mode: 'check', leg }), { ok: false, error: 'live-closed' }); assert.equal((await ask({ mode: 'check-dry' })).ok, false); assert.equal(real, 0);
  } finally { globalThis.fetch = before; }
});

test('the builder stops at its caps and on the first refusal', async () => {
  const b = require('../../ops/trip-bank/build.cjs'), M = require(D + 'opportunities/opportunity-world'), now = Date.now(), month = new Date(now + 60 * 864e5).toISOString().slice(0, 7);
  const origin = M.resolveOrigin('Toronto (YYZ)'), city = (code, cityId, name, countryCode, lat, lon) => [code, { code, cityId, name, countryCode, lat, lon, nightlyUsd: 40, region: 'Europe', quality: .6, wow: .6 }];
  const cities = new Map([city('LIS', 'lisbon-pt', 'Lisbon', 'PT', 38.72, -9.14), city('MAD', 'madrid-es', 'Madrid', 'ES', 40.42, -3.7)]), rows = [], day = n => new Date(Date.parse(month + '-01') + n * 864e5).toISOString().slice(0, 10);
  for (let d = 0; d < 40; d++) for (const [from, to, priceUsd] of [[origin.homeCode, 'LIS', 300], ['LIS', 'MAD', 40], ['MAD', origin.homeCode, 300], [origin.homeCode, 'MAD', 300], ['MAD', 'LIS', 40], ['LIS', origin.homeCode, 300]]) rows.push({ from, to, date: day(d), priceUsd, observedAt: new Date(now - 36e5).toISOString() });
  const needs = [{ month, budgetUsd: 1500, adults: 1 }], ok = p => p.leg ? { ok: true, priceUsd: 250, stops: 0, minutes: 400, arrives: p.leg.date + 'T10:00', observedAt: new Date(now).toISOString() } : { ok: true, usd: 200 };
  const r = await b.run({ origin, cities, rows, needs, now, caps: { flights: 9, stays: 6 }, ask: async p => ok(p) });
  assert.ok(r.count.flights > 0 && r.count.flights <= 9 && r.count.stays <= 6); assert.ok(r.groups.size > 0);
  const notes = [], cut = await b.run({ origin, cities, rows, needs, now, caps: { flights: 9, stays: 6 }, journal: { write: x => notes.push(x) }, ask: async p => ok(p) });
  assert.equal(notes.length, cut.count.flights + cut.count.stays); assert.equal(notes.some(x => x.kind === 'stays' && (x.answer || x.usd)), false, 'no hotel price is written');
  const flown = notes.filter(x => x.kind === 'flights').map(x => x.key), again = []; await b.run({ origin, cities, rows, needs, now, caps: { flights: 20, stays: 20 }, journal: { past: notes }, ask: async p => { if (p.leg) again.push(p.leg.from + '>' + p.leg.to + '|' + p.leg.date); return ok(p); } });
  assert.equal(again.some(k => flown.includes(k)), false, 'a paid answer is not bought twice');
  let gone = 0; await assert.rejects(b.run({ origin, cities, rows, needs: [1300, 1500, 1700].map(budgetUsd => ({ ...needs[0], budgetUsd })), now, ask: async () => { gone++; throw Error('socket'); } }), /five answers/); assert.equal(gone, 5);
  let n = 0; await assert.rejects(b.run({ origin, cities, rows, needs, now, ask: async () => { n++; return { ok: false, error: 'supplier refused: 429' }; } }), /429/); assert.equal(n, 1);
  // Last: after a 429 the adapter itself refuses further requests in this process.
  const refuse = async () => ({ ok: false, status: 429, headers: { get: () => null }, text: async () => '{}' });
  await assert.rejects(require('../../ops/trip-bank/checks.cjs').checkLeg({ from: 'YYZ', to: 'LIS', date: '2099-02-04' }, { env: {}, key: 'k', fetch: refuse }), /refused/);
});

test('a part of the world the need does not have yet is worth more than another trip of the same kind', () => {
  const { worth } = require(D + 'trip-bank/trip-bank'), trip = regions => ({ appeal: .5, countries: 2, regions: new Set(regions), cities: [{ cityId: 'x1', countryCode: 'X1' }, { cityId: 'x2', countryCode: 'X2' }] });
  const held = [{ mix: 'europe', ids: new Set(['a']), lands: new Set(['A']) }, { mix: 'europe', ids: new Set(['b']), lands: new Set(['B']) }];
  assert.ok(worth(trip(['europe', 'africa']), { use: .8 }, held, new Map()) > worth(trip(['europe']), { use: .8 }, held, new Map()) + .15);
});

test('the first trips on a page share no city where possible, and none is lost', () => {
  const t = (...c) => ({ stops: c.map(cityId => ({ cityId })) }), a = t('rome', 'malaga'), b = t('malaga', 'prague'), c = t('lisbon', 'madrid'), d = t('rome', 'madrid');
  assert.deepEqual(source.spread([a, b, c, d]), [a, c, b, d]); assert.deepEqual(source.spread([a, d]), [a, d]);
});

test('Explore More with a bank: every other trip once, new places first, nothing lost', () => {
  const { varied } = require(D + 'discovery/selective'), t = (ids, checkedBefore) => ({ stops: ids.map(cityId => ({ cityId })), fareMap: { opportunity: { checkedBefore } } });
  const page = t(['rome', 'malaga']), a = t(['rome']), b = t(['lisbon', 'madrid']), c = t(['oslo', 'cork'], true), d = t(['madrid', 'porto'], true);
  assert.deepEqual(varied([a, b, c, d], [page]), [c, d, a, b].sort((x, y) => [c, d, a, b].indexOf(x) - [c, d, a, b].indexOf(y)));
  assert.deepEqual(source.otherTrips([page], [t(['malaga', 'rome']), b, t(['madrid', 'lisbon']), a]), [b, a]);
});

test('the extra Explore list never reaches the customer reply and is used for Explore alone', () => {
  const s = fs.readFileSync(path.resolve(__dirname, '../../backend/services/domain/tours/generated-tour.js'), 'utf8');
  assert.match(s, /explorePool=\[\],\.\.\.exposedResult\}=result;/); assert.equal((s.match(/explorePool/g) || []).length, 3);
});

test('the comparison gives Explore its own allowance and still stops at it', async () => {
  const { gate } = require('../../ops/live/paired-staging/engine.cjs'), sends = [], allowance = { cap: 1 };
  const f = gate({ mode: 'dry', allowance, sends, phase: { now: 'search', price: () => 300 } }), ask = () => f('https://ignav.com/api/fares/one-way', { method: 'POST', body: JSON.stringify({ origin: 'YYZ', destination: 'LIS', departure_date: '2027-02-04' }) });
  await ask(); await assert.rejects(ask(), /request cap/); allowance.cap = sends.length + 1; await ask(); await assert.rejects(ask(), /request cap/); assert.equal(sends.length, 2);
});

test('a limit per city keeps one city from filling the bank; without it nothing changes', async () => {
  const uses = r => { const n = {}; for (const g of r.groups.values()) for (const c of [...g.variants.values()][0].order) n[c] = (n[c] || 0) + 1; return Math.max(0, ...Object.values(n)); };
  const free = await run(), same = await run({ options: { maxPerCity: Infinity } }), capped = await run({ options: { maxPerCity: 1 } });
  assert.equal(same.groups.size, free.groups.size); assert.ok(capped.groups.size > 0); assert.ok(uses(capped) <= 1);
});

test('the first round takes checked trips in the bank order, not in the order of estimated prices', () => {
  const s = fs.readFileSync(path.resolve(__dirname, '../../backend/services/domain/tours/generated-tour.js'), 'utf8');
  const line = s.match(/const checkedBefore=(queue\.filter\(.*?\)\.sort\(.*?\)\.slice\(0,width\));/); assert.ok(line);
  const t = (id, poolRank, checkedBefore = true) => ({ id, poolRank, fareMap: { opportunity: { checkedBefore } } });
  const queue = [t('cheap', 5), t('usual', 1, false), t('two-countries', 2), t('other', 3)];
  assert.deepEqual(new Function('queue', 'width', 'return ' + line[1])(queue, 2).map(x => x.id), ['two-countries', 'other']);
  assert.deepEqual(queue.map(x => x.id), ['cheap', 'usual', 'two-countries', 'other']);
});

test('hotel pacing: waits only when the last minute is too full, and never for ever', () => {
  const { waitMs } = require('../../ops/live/paired-staging/pace.cjs'), now = 1e9, at = (n, ago) => Array(n).fill(now - ago);
  assert.equal(waitMs(at(100, 1000), now, 22, 0), 0); assert.equal(waitMs(at(18, 1000), now, 22, 40), 0);
  assert.equal(waitMs([...at(10, 50000), ...at(12, 5000)], now, 22, 40), 10001);
  assert.equal(waitMs(at(40, 61000), now, 22, 40), 0); assert.equal(waitMs([], now, 50, 40), 0); assert.equal(waitMs(at(3, 20000), now, 50, 40), 40001);
});

test('the bank summary counts combinations, countries and needs', () => {
  const { coverage } = require('../../ops/trip-bank/coverage.cjs'), city = (name, countryCode, region) => ({ name, countryCode, region });
  const cities = new Map([['LIS', city('Lisbon', 'PT', 'europe')], ['OPO', city('Porto', 'PT', 'europe')], ['CMN', city('Casablanca', 'MA', 'africa')]]);
  const v = (order, fits) => ({ order, nights: order.map(() => 3), fits }), need = { month: '2027-01', budgetUsd: 1470, adults: 1 };
  const groups = new Map([['a', { variants: new Map([['1', v(['LIS', 'OPO'], [need])], ['2', v(['OPO', 'LIS'], [need])]]) }], ['b', { variants: new Map([['1', v(['LIS', 'CMN'], [])]]) }]]);
  const c = coverage({ cities, groups });
  assert.deepEqual([c.combinations, c.dated, c.multiCountry, c.moreThanOneRegion, c.cities[0], c.fits], [2, 3, 1, 1, ['Lisbon', 2], { '2027-01 2000 CAD x1': 1 }]);
});

test('the comparison summary uses complete pairs only and applies the fixed rule', () => {
  const { compare } = require('../../ops/trip-bank/compare.cjs'), card = (route, multiCountry) => ({ route, multiCity: true, multiCountry, countries: [], flightsLive: true, staysLive: true });
  const row = (pair, algorithm, cards) => ({ pair, algorithm, ok: true, cards, counted: 5, searchMs: 1000, verification: { attempts: [] }, explore: null });
  const a = card('Rome 3n > Oslo 3n', true), b = card('Lisbon 3n > Porto 3n', false);
  const r = compare([row(1, 'baseline', [a]), row(1, 'bank', [a, a]), row(2, 'baseline', [b]), row(2, 'bank', [b, b]), row(3, 'bank', [a, a, a])]);
  assert.equal(r.completePairs, 2); assert.deepEqual([r.baseline.trips, r.bank.trips], [2, 4]); assert.deepEqual(r.rule, { trips20PercentMore: true, twiceMultiCountry: true, noMoreEmptyPages: true });
  assert.equal(compare([row(1, 'baseline', [b]), row(1, 'bank', [b])]).rule.twiceMultiCountry, false);
});
