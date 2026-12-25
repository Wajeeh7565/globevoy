'use strict';
// GV-TRIP-BANK-PROD-002: whole customer searches with the real product code, on the invented world of ops/trip-bank/benchmark: V55, the bank,
// the live checks through the website's own supplier adapters, Explore More and the background checker. A clock that moves by itself, a
// table in memory, no supplier and no AWS call. It shows that the parts work together; it says nothing about real prices.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ROOT = path.resolve(__dirname, '../..'), B = path.join(ROOT, 'ops/trip-bank/benchmark/'), folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-trip-bank-'));
require(B + 'clock.cjs').install(Date.parse('2026-12-14T00:00:00Z')); // before any product code is loaded, some of it keeps the clock it first sees
require(B + 'example-world.cjs').write(folder, { places: ['lisbon-pt', 'porto-pt', 'madrid-es', 'paris-fr', 'budapest-hu', 'krakow-pl', 'mexico-city-mx', 'cancun-mx'] });
const { createSite, pageOrder, DAY } = require(B + 'site.cjs'), START = Date.parse('2026-12-14T00:00:00Z'), HOUR = 3600000;
const site = createSite({ root: ROOT, world: folder + '/world.json.gz', snapshot: folder + '/main4.json.gz', settings: folder + '/settings.json', seed: 1, start: START, planNow: Date.parse('2026-12-25T00:00:00Z'), flags: { FARE_MAP_TRIP_BANK: 'on' } });
const M = require(ROOT + '/backend/services/domain/trip-bank/memory'), S = require(ROOT + '/backend/services/domain/trip-bank/search');
test.after(() => { site.restore(); fs.rmSync(folder, { recursive: true, force: true }); });

const bank = on => { process.env.FARE_MAP_TRIP_BANK = on ? 'on' : ''; }, rows = re => [...site.table.rows].filter(([pk]) => re.test(pk)).flatMap(([, l]) => [...l.values()]), passes = () => rows(/^TBPASS/).filter(r => !r.sk.S.startsWith('x')).length;
let turn = 0; const later = (hours = 1) => { site.clock.jump(site.clock.now() + hours * HOUR); M._internal.reset(); }, ask = (budget, adults = 1, more = {}) => site.search({ month: '2027-02', budget, adults, visitor: more.visitor || 'visitor-' + turn++, more: more.more });
const cardsOf = r => [...new Map([r.tour, ...(r.tours || [])].filter(Boolean).map(t => [S.routeKey(t), t])).values()], facts = r => JSON.stringify(cardsOf(r).map(t => [S.routeKey(t), t.legs.map(l => [l.departureDate, Math.round(l.estimatedTransportUsd)]), t.stops.map(s => s.nights)]));
const live = t => t.legs.every(l => l.liveFareVerified === true && l.providerDateEvidence?.sourceType === 'LIVE') && t.stops.every(s => s.hotel);

test('switched off: V55 alone, not one row of the bank is read or written', async () => {
  bank(false); const seen = [], real = site.table.dynamo.send; site.table.dynamo.send = c => { const i = c.input; seen.push(i.ExpressionAttributeValues?.[':pk']?.S || i.Key?.pk?.S || i.Item?.pk.S || JSON.stringify(i.RequestItems || '')); return real(c); };
  const { result, out } = await ask(2500, 1, { visitor: 'same' }); site.table.dynamo.send = real; assert.equal(seen.some(pk => /TB(PASS|LEG|ASK|CTRL)/.test(pk)), false); assert.equal(site.table.rows.size, 0); assert.equal(out.bank, null);
  // The brake and a broken storage give the very same page for the same number of requests.
  bank(true); const o = { env: process.env, dynamo: site.table.dynamo, clock: site.clock.now }; later(0); await M.setBrake(true, { by: 'test' }, o); M._internal.reset(); const t0 = site.clock.now(), before = site.table.rows.size, braked = await ask(2500, 1, { visitor: 'same' });
  assert.equal(facts(braked.result), facts(result)); assert.deepEqual([braked.out.flights, braked.out.stays], [out.flights, out.stays]); assert.equal(braked.out.bank.bank, 'brake'); assert.equal(site.table.rows.size, before, 'nothing is written while the brake is on'); assert.ok(site.clock.now() - t0 <= 60000);
  await M.setBrake(false, { by: 'test' }, o); site.table.fail(true); M._internal.reset(); const down = await ask(2500, 1, { visitor: 'same' }); site.table.fail(false); assert.equal(facts(down.result), facts(result)); assert.equal(down.out.bank.bank, 'storage-error'); M._internal.reset();
});

test('the checker fills the memory through the website\'s own supplier adapters, for one and for two adults', async () => {
  site.table.rows.clear(); let flights = 0; for (let i = 0; i < 6; i++) { later(4); const r = await site.build({ settings: { TRIP_BANK_DAILY_FLIGHTS: '75', TRIP_BANK_DAILY_STAYS: '60' } }); assert.equal(r.state, 'done', r.why); flights += r.flights; }
  assert.ok(flights > 10 && flights <= 150); const m = await M.load('YTO', { env: process.env, dynamo: site.table.dynamo, clock: site.clock.now }), parties = new Set([...m.groups.values()].flatMap(g => [...g.variants.values()].map(v => v.adults))); assert.deepEqual([...parties].sort(), [1, 2]); assert.ok(m.groups.size >= 5);
});

test('a customer gets trips from the bank and from V55 together, every one checked live in this very search', async () => {
  let fromBank = 0, shown = 0; for (const [budget, adults] of [[2000, 1], [3000, 1], [4000, 2]]) {
    later(); const from = site.sent.length, { result, out } = await ask(budget, adults), cards = cardsOf(result), mine = site.sent.slice(from).filter(x => x.phase === 'search'); shown += cards.length; fromBank += out.bank.fromBank;
    assert.ok(cards.every(live), 'nothing unchecked is shown'); assert.ok(mine.length <= 20, 'the limit of a search is unchanged'); assert.ok(mine.filter(x => x.provider === 'flights').length >= cards.reduce((n, t) => n + t.legs.length, 0) && mine.filter(x => x.provider === 'hotels').length >= cards.reduce((n, t) => n + t.stops.length, 0));
    for (const t of cards) assert.ok(t.displayBudget.lineItems.exactTotal <= budget, 'inside the budget'); assert.equal('tripBank' in result || 'explorePool' in result, false, 'the bank\'s own lists stay on the server');
  }
  assert.ok(shown >= 6 && fromBank >= 2, shown + ' ' + fromBank);
});

test('what one customer\'s checks found helps the next, and says nothing about who asked', async () => {
  site.table.rows.clear(); M._internal.reset(); const first = await ask(3000, 1, { visitor: 'first-person' }); assert.equal(first.out.bank.fromBank, 0); assert.equal(passes(), first.out.trips.length); assert.ok(first.out.trips.length > 0); assert.equal(rows(/^TBASK/).length, 1);
  const text = JSON.stringify([...site.table.rows.values()].map(l => [...l.values()])); assert.equal(/first-person|Benchmark|hotel|offer/i.test(text), false);
  later(); const next = await ask(3000, 1, { visitor: 'second-person' }); assert.ok(next.out.bank.fromBank + next.out.bank.bankChecks > 0); assert.ok(next.out.trips.length > 0);
  later(); const couple = await ask(3000, 2); assert.equal(couple.out.bank.fromBank, 0, 'a price for one is never used for two');
  later(); const dates = await ask(3000, 1, { more: { departureDate: '2027-02-03', returnDate: '2027-02-12', dateMode: 'exact' } }); assert.deepEqual([dates.out.bank.bank, dates.out.bank.fromBank], ['exact-dates', 0], 'own dates: V55 alone');
  const kept = [passes(), rows(/^TB/).length]; later(); const child = await ask(3000, 1, { more: { children: '1', childAges: '7', passengers: '2' } }); assert.equal(child.out.bank.bank, 'children'); assert.deepEqual([passes(), rows(/^TB/).length], kept, 'and with children nothing is kept either');
});

test('Explore More: ideas of the bank come with prices for this party, and a click is checked live with its own allowance', async () => {
  later(); const { result } = await ask(2500), ideas = pageOrder(result.supplement?.explore?.ideas || []); assert.ok(ideas.length >= 3); const shown = new Set(cardsOf(result).map(S.routeKey)); for (const i of ideas) assert.equal(shown.has(i.stops.map(s => String(s.cityId).toLowerCase()).join('>')), false, 'not what is on the page already');
  const from = site.sent.length, r = await site.click(result, ideas[0]); assert.equal(r.flights + r.stays, site.sent.length - from); assert.ok(r.flights + r.stays <= 20); if (r.ok) assert.ok(r.total <= 2500); else assert.ok(r.why);
});

test('after 36 hours without checks nothing of the bank is used any more', async () => {
  later(37); const { out } = await ask(3000); assert.equal(out.bank.fromBank, 0); assert.ok(['no-match', 'used'].includes(out.bank.bank)); assert.equal(out.bank.bankChecks, 0);
});

test('a used-up flight allowance: no unchecked trip is shown, hardly a hotel is asked, and the bank learns nothing wrong', async () => {
  later(); site.setClosed({ flights: 402 }); const before = [passes(), rows(/^TBLEG/).length], { result, out } = await ask(3000); site.setClosed({}); assert.equal(cardsOf(result).length, 0); assert.ok(out.stays <= 4, 'only those asked side by side with the first flights'); assert.deepEqual([passes(), rows(/^TBLEG/).length], before);
  later(); assert.ok((await ask(3000)).out.trips.length > 0, 'the next search works again');
});
void DAY;
