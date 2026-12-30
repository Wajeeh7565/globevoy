'use strict';
// The offline benchmark: the same customers, prices, reply times and faults for every version of GlobeVoy.
//   node bench.cjs <version> <seed> [days] [warm-up days]      versions: see VERSIONS. One line per search goes to BENCH_OUT.
//   node bench.cjs banks <seed> [days] [warm-up days]          the daily banks of GV-TRIP-BANK-PROD-001, needed once per seed
// Private inputs, never in this repository: BENCH_DATA (world.json.gz, main4.json.gz, settings.json, demand.json).
// OLD_ROOT: a checkout of GV-TRIP-BANK-PROD-001 (548842c), for the versions B and C. FAULT=<name>: a bad day, see faults.cjs.
const fs = require('node:fs'), path = require('node:path'), { createSite, pageOrder } = require('./site.cjs'), { hash } = require('./world.cjs'), { fault } = require('./faults.cjs');
const HOUR = 3600000, DAY = 24 * HOUR, data = process.env.BENCH_DATA, out = process.env.BENCH_OUT, NEW = path.resolve(__dirname, '../../..'), OLD = process.env.OLD_ROOT;
const START = Date.parse('2026-12-14T00:00:00Z'), PLAN = Date.parse('2026-12-25T00:00:00Z'), MONTHS = ['2027-01', '2027-02', '2027-03'];
const old = more => ({ FARE_MAP_TRIP_BANK: 'on', FARE_MAP_TRIP_BANK_PERCENT: '100', ...more }), hybrid = { FARE_MAP_TRIP_BANK: 'on' };
const VERSIONS = {
  A: { name: 'V55 today' },
  B: { name: 'Trip bank as tested live, for everybody', root: 'old', flags: old({ FARE_MAP_TRIP_BANK_ADULTS: '1,2', FARE_MAP_TRIP_BANK_MIN_CAD: '0' }) },
  C: { name: 'Daily trip bank as prepared in PROD-001 (one adult, from C$2,500)', root: 'old', flags: old({ FARE_MAP_TRIP_BANK_ADULTS: '1', FARE_MAP_TRIP_BANK_MIN_CAD: '2500' }) },
  D: { name: 'New search, half of the cities every day (48 hours)', flags: hybrid, builder: { everyHours: 24, halves: true }, own: false },
  E: { name: 'New search, adaptive checker', flags: hybrid, builder: { everyHours: 4 }, own: false },
  F: { name: 'Final: adaptive checker and customers\' own checks', flags: hybrid, builder: { everyHours: 4 }, own: true }
};
const DAILY = { flights: Number(process.env.FLIGHTS || 75), stays: Number(process.env.STAYS || 60) };

// The customers: when they come, what they ask and which Explore idea they open. The same for every version of one seed.
function customers(seed, days, perDay) {
  const mix = JSON.parse(fs.readFileSync(data + '/demand.json', 'utf8')), list = [], u = k => hash(seed + '~' + k) % 1000003 / 1000003;
  const pick = (weights, x) => { let n = x * weights.reduce((a, b) => a + b, 0); for (let i = 0; i < weights.length; i++) if ((n -= weights[i]) < 0) return i; return weights.length - 1; };
  const person = (id, kind, day, q) => list.push({ id, kind, at: START + day * DAY + (pick(mix.hours, u(id + 'h')) + u(id + 'm')) * HOUR, month: MONTHS[pick(mix.months, u(id + 'mo'))], position: [1, 1, 1, 1, 1, 2, 3, 5, 10, 20][Math.floor(u(id + 'p') * 10)], ...q });
  for (let day = 0; day < days; day++) for (let i = 0; i < perDay; i++) { const id = `c${seed}-${day}-${i}`, c = mix.cells[pick(mix.cells.map(x => x.w), u(id + 'c'))]; person(id, 'usual', day, { budget: c.budget, adults: c.adults }); }
  return { list, u, mix };
}
// Every budget and party of the assignment, each month once per seed, spread over the measured days. They are not counted by the
// bank and teach it nothing, so they do not change what the usual customers see.
const BUDGETS = [500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 3000, 3500, 4000, 5000, 6000];
function probes(seed, warm, days, u) {
  return BUDGETS.flatMap(budget => [1, 2].flatMap(adults => MONTHS.map(month => { const id = `p${seed}-${budget}-${adults}-${month}`; return { id, kind: 'probe', at: START + (warm + u(id + 'd') * days) * DAY, month, budget, adults, position: [1, 1, 1, 1, 1, 2, 3, 5, 10, 20][Math.floor(u(id + 'p') * 10)] }; })));
}

const banksDir = seed => path.join(data, '..', 'banks', String(seed));
// PROD-001's own daily job, once a day at 07:00, on this seed's prices.
async function oldBanks(seed, days) {
  const site = open({ root: 'old', flags: old({}) }, seed), S = require(site.D + 'opportunities/opportunity-catalogue-store'), I = require(site.D + 'trip-bank/inputs'), J = require(site.D + 'trip-bank/build-job'), checks = require(site.D + 'trip-bank/supplier-checks'), rows = [], b = site.table.body;
  const world = I.world({ fares: Object.entries(site.world.calendar).map(([k, usd]) => { const [from, to, date] = k.split('|'); return { from, to, date, priceUsd: usd, source: 'ignav-calendar' }; }), snapshot: { priceIndex: b.priceIndex, memory: b.memory, partitions: b.partitions } });
  for (let day = 0; day < days; day++) {
    site.clock.jump(START + day * DAY + 7 * HOUR); site.setPhase('builder'); const from = site.sent.length, dir = path.join(banksDir(seed), String(day)), at = new Date(site.clock.now() - DAY).toISOString(), env = { ...process.env, TRIP_BANK_BUILD: 'on', TRIP_BANK_BUILD_APPROVED: 'true', IGNAV_QUOTA_ENABLED: 'off', NUITEE_QUOTA_ENABLED: 'off' };
    const r = await site.clock.until(J.handler({ globevoyJob: 'trip-bank' }, {}, { env, clock: site.clock.now, backend: S.fileBackend(dir), loadInputs: async () => ({ ...world, rows: world.rows.map(f => ({ ...f, observedAt: at })) }), log: () => {}, checkLeg: l => checks.checkLeg(l, { env, key: 'none', fetch: site.net }), checkStay: x => checks.checkStay(x, { env, key: 'none', fetch: site.net }) }));
    const mine = site.sent.slice(from); rows.push({ day, at: site.clock.now(), ok: r.ok, state: r.state, why: r.why, trips: r.trips, multiCountry: r.multiCountry, cities: r.cities, flights: mine.filter(x => x.provider === 'flights').length, stays: mine.filter(x => x.provider === 'hotels').length });
  }
  fs.writeFileSync(path.join(banksDir(seed), 'days.json'), JSON.stringify(rows)); return rows;
}

function open(v, seed, faults) {
  return createSite({ root: v.root === 'old' ? OLD : NEW, world: data + '/world.json.gz', snapshot: data + '/main4.json.gz', settings: data + '/settings.json', cache: path.join(data, '..', 'v55'), seed, start: START, planNow: PLAN, flags: { ...v.flags, ...JSON.parse(process.env.FLAGS || '{}') }, faults });
}

async function run(id, seed, days, warm) {
  const v = VERSIONS[id], F = fault(process.env.FAULT || 'none', START + warm * DAY), site = open(v, seed, F.world), { list, u, mix } = customers(seed, warm + days, Number(process.env.PER_DAY || 0) || JSON.parse(fs.readFileSync(data + '/demand.json', 'utf8')).perDay), events = [], lines = [], end = START + (warm + days) * DAY; void mix;
  const usual = v.builder ? list : list.filter(c => c.at >= START + warm * DAY); events.push(...usual, ...(process.env.PROBES === 'off' ? [] : probes(seed, warm, days, u)));
  if (v.builder && DAILY.flights > 0) for (let t = START, turn = 0; t < end; t += v.builder.everyHours * HOUR, turn++) events.push({ kind: 'builder', at: t + 60000, turn });
  events.sort((a, b) => a.at - b.at);

  let oldLog = null, load = null; const write = process.stdout.write.bind(process.stdout); process.stdout.write = (t, ...a) => { if (/"event":"gv-trip-bank"/.test(t)) { oldLog = JSON.parse(t); return true; } return write(t, ...a); };
  if (v.root === 'old') {
    const S = require(site.D + 'opportunities/opportunity-catalogue-store'), R = require(site.D + 'trip-bank/rollout'), built = JSON.parse(fs.readFileSync(path.join(banksDir(seed), 'days.json'), 'utf8')).filter(b => b.ok), usable = built.filter(b => !F.builder(b.at) || (F.builder(b.at) === 'killed' && b.day % 2 === 0)); let held = null; // PROD-001 publishes a whole bank or nothing
    load = async () => { const now = site.clock.now(), b = usable.filter(x => x.at <= now).pop(); if (F.brake(now)) return { bank: null, why: 'brake' }; if (F.storage(now) === 'down') return { bank: null, why: 'storage-error' }; if (!b || (F.damages && b.at < START + warm * DAY && now >= START + warm * DAY)) return { bank: null, why: 'missing' }; if (held?.day !== b.day) held = { day: b.day, bank: await S.catalogueStore(S.fileBackend(path.join(banksDir(seed), String(b.day))), { prefix: 'trip-bank' }).load('YTO', { now }) }; const why = R.unusable(held.bank, now); return why ? { bank: null, why } : { bank: held.bank, why: null }; };
  }
  const half = turn => t => t.cities.filter(c => hash('half' + c.cityId) % 2 === turn % 2).length * 2 >= t.cities.length, customersTeach = v.own ? null : pk => /^TB(PASS|LEG)/.test(pk);
  let hit = false, braked = false; const M = v.root === 'old' ? null : require(site.D + 'trip-bank/memory'), own = { env: process.env, dynamo: site.table.dynamo, clock: site.clock.now };
  for (const c of events) {
    if (c.at > site.clock.now()) site.clock.jump(c.at); site.table.mute(null); const storage = F.storage(c.at); site.setClosed(F.closed(c.at)); site.table.fail(storage === 'down');
    if (storage === 'damaged' && !hit) { hit = true; for (const [pk, list] of site.table.rows) if (/^TB(PASS|LEG|ASK)/.test(pk)) for (const r of list.values()) r.v = { S: r.v.S.slice(0, 9) }; }
    if (M && F.brake(c.at) !== braked) { braked = F.brake(c.at); await M.setBrake(braked, { by: 'benchmark' }, own); }
    if (c.kind === 'builder') { const bad = F.builder(c.at); if (bad === 'stopped') continue; const began = site.clock.now(), r = await site.build({ kill: bad === 'killed' && c.turn % 2 ? 9000 : 0, context: bad === 'short' ? { getRemainingTimeInMillis: () => 82000 - (site.clock.now() - began) } : undefined, everyHours: v.builder.everyHours, settings: { TRIP_BANK_DAILY_FLIGHTS: String(DAILY.flights), TRIP_BANK_DAILY_STAYS: String(DAILY.stays), ...JSON.parse(process.env.BUILDER || '{}') }, options: JSON.parse(process.env.OPTIONS || '{}'), only: v.builder.halves ? half(c.turn) : null }); lines.push({ kind: 'builder', at: c.at - START, state: r.state, why: r.why, flights: r.flights, stays: r.hotels, checked: r.checked, passed: r.passed, failed: r.failed }); continue; }
    site.table.mute(c.kind === 'probe' ? () => true : customersTeach); oldLog = null;
    const { result, out: o } = await site.search({ month: c.month, budget: c.budget, adults: c.adults, visitor: c.id }, load ? { tripBankSource: load } : {}), ideas = pageOrder(result.supplement?.explore?.ideas || []);
    const idea = ideas[c.position - 1], facts = i => { const s = site.sureOf?.(i); return { stops: i.stops.length, live: i.liveFlights || null, est: i.estimate, p: s ? Math.round(s.p * 1000) / 1000 : null, bank: s?.bank ?? null }; }, about = idea && facts(idea);
    // EXPLORE_AT: more clicks on the same page, only to measure; they teach the bank nothing.
    const extra = c.at >= START + warm * DAY && process.env.EXPLORE_AT ? process.env.EXPLORE_AT.split(',').map(n => ideas[n - 1] && { at: Number(n), idea: ideas[n - 1], ...facts(ideas[n - 1]) }).filter(Boolean) : [];
    const click = idea ? await site.click(result, idea) : null; if (extra.length) { site.table.mute(() => true); for (const x of extra) { const r = await site.click(result, x.idea); delete x.idea; Object.assign(x, { ok: r.ok, why: r.code || r.why, reason: r.why, total: r.total, flights: r.flights, stays: r.stays, ms: r.ms, over: r.over }); } }
    if (c.at < START + warm * DAY) continue;
    const bank = o.bank?.bank ?? oldLog?.bank ?? null; lines.push({ kind: c.kind, id: c.id, at: c.at - START, q: [c.month, c.budget, c.adults], trips: o.trips, checks: o.checks.map(x => ({ c: x.c, ok: x.ok, why: x.why })), flights: o.flights, stays: o.stays, ms: o.ms, bank, fromBank: o.bank?.fromBank ?? null, bankChecks: o.bank ? [o.bank.bankChecks, o.bank.bankPassed] : null, ideas: ideas.length, ideaCities: [...new Set(ideas.flatMap(i => i.stops.map(s => s.cityId || s.city)))].length, ...(process.env.IDEA_CITIES ? { ideaCityIds: [...new Set(ideas.flatMap(i => i.stops.map(s => s.cityId || s.city)))] } : {}), multi: ideas.filter(i => i.stops.length > 1).length, position: c.position, click: click && { ok: click.ok, why: click.why, code: click.code, ...about, total: click.total, over: click.over, flights: click.flights, stays: click.stays, ms: click.ms }, ...(extra.length ? { extra } : {}) });
  }
  fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${id}-${seed}.ndjson`), lines.map(x => JSON.stringify(x)).join('\n') + '\n'); return lines;
}

module.exports = { VERSIONS, run, oldBanks, customers, probes, BUDGETS, START, DAY };
if (require.main === module) {
  const [id, seed, days = 8, warm = 2] = process.argv.slice(2); if (!data || !out) throw Error('BENCH_DATA and BENCH_OUT are needed');
  const t0 = process.hrtime.bigint(); (id === 'banks' ? oldBanks(Number(seed), Number(days) + Number(warm)) : run(id, Number(seed), Number(days), Number(warm))).then(r => { console.log(id, seed, 'lines', r.length, 'seconds', Number((process.hrtime.bigint() - t0) / 1000000000n)); process.exit(0); }).catch(e => { console.log('FAILED', id, seed, e); process.exit(1); });
}
