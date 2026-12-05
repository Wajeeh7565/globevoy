#!/usr/bin/env node
'use strict';
// GV-REC-V2-V49 task B: build the dry-run Ignav calendar manifest for one origin from local read-only snapshots.
// No provider, AWS or network call. Output goes to .cache/ (or --out) and is not tracked by Git.
//
//   node ops/planner-v2/calendar-plan/build-calendar-manifest.cjs --fixture <replay.json> --fares <toronto-fares.json>
//     --flags <prod-flags.json> [--months 2027-01,2027-02,2027-03] [--out .cache/v49-calendar-manifest.json]
//     [--store-returns <return-months.json>] [--scheduled <schedule-coverage.json>]
//     [--calendar-used 90] [--billing-used 1211] [--december-requests 300] [--events <dir>]
//
// --fixture  offline replay fixture (root = origin outbound Travelpayouts rows by month; calendar = Ignav cells)
// --fares    audit snapshot of the origin's fare partitions (per destination: outbound and return month counts)
// --flags    non-secret production flag values used for the eligibility predicate (same as the V48 audit)
// --store-returns  read-only result of checking the fare store for each set-C return month:
//                  [{ market, month, rows, newest }] (fresh = newest within 7 days of --now). Makes set C exact.
// --scheduled      route aggregates from an authorized schedule sample ({ routes: [{ airport }] }): airports with
//                  scheduled service from the origin score 1 for connectivity. No raw schedule rows are read.
// --calendar-used / --billing-used  the Ignav ledger for the current billing month (read-only), for the options.
// --events <dir>   write one operator invocation event per batch of 50 exact jobs, per option (default under .cache/).
const fs = require('fs'), path = require('path');
const { buildPlan, schedule, monthlyBudget, invocationEvents } = require('./calendar-gap-plan.cjs');

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i];
  return o;
}

function loadMarkets(repo, flagsFile) {
  const settings = JSON.parse(fs.readFileSync(path.join(repo, 'backend/config/lambda-settings.json'), 'utf8')).settings;
  Object.assign(process.env, settings, flagsFile ? JSON.parse(fs.readFileSync(flagsFile, 'utf8')) : {});
  const I = require(path.join(repo, 'backend/services/domain/fare-map/fare-map-optimizer'))._internal;
  const foundation = new Map(require(path.join(repo, 'backend/data/grouped-city-foundation.json')).records.map(r => [r.cityId, r]));
  const ag = require(path.join(repo, 'backend/data/agoda-city-accommodation-summary.json'));
  const gi = ag.fields.indexOf('good3to4Stars');
  return I.rows().filter(I.eligible).map(r => {
    const u = r.unifiedRegistry || {}, f = foundation.get(u.cityId) || {}, code = I.code(r);
    return { market: code, cityId: u.cityId, name: u.displayName || r.canonicalCityName, country: r.countryCode,
      lat: r.latitude, lon: r.longitude, preferredAirport: u.origin?.preferredAirportCode || r.primaryAirportCode || code,
      airports: u.origin?.airportCodes || [], group: f.group || null, gatewayStrength: f.multiCitySuitability?.gatewayStrength || null,
      readinessScore: f.multiCitySuitability?.readinessScore, regionCluster: f.multiCitySuitability?.regionCluster || null,
      compatibleClusters: f.multiCitySuitability?.compatibleRegionClusters || [], themeScores: f.cityIntelligence?.themeScores || {},
      hotelGood3to4: ag.cities[code]?.[gi] || 0 };
  });
}

function evidenceFrom({ fixture, fares, markets }) {
  // Market resolution: exact market code first, then a physical airport of exactly one eligible market.
  const byCode = new Map(markets.map(m => [m.market, m.market]));
  const byAirport = new Map();
  for (const m of markets) for (const a of m.airports) byAirport.set(a, byAirport.has(a) && byAirport.get(a) !== m.market ? null : m.market);
    const tpOut = new Map();
  for (const r of fixture.root) { const m = byCode.get(r.destination); if (!m) continue; if (!tpOut.has(m)) tpOut.set(m, new Set()); tpOut.get(m).add(r.month); }
  // Horizon-wide counts come from the audit snapshot, by market code only: alias airport rows (for example CTU for
  // market TFU) are reported in the manifest but do not make the market's own code usable by the planners.
  const tpRetCount = new Map(), tpOutCount = new Map();
  for (const r of fares.rows) {
    if (!byCode.has(r.code)) continue;
    if (r.outMonths > 0) tpOutCount.set(r.code, r.outMonths);
    if (r.returnMonths > 0) tpRetCount.set(r.code, r.returnMonths);
  }
  const calendar = new Map();
  for (const c of fixture.calendar) {
    const key = c.providerOrigin + '>' + c.providerDestination;
    if (!calendar.has(key)) calendar.set(key, new Map());
    const e = calendar.get(key).get(c.month) || { cells: 0, newestObservedAt: c.observedAt };
    e.cells++; if (Date.parse(c.observedAt) > Date.parse(e.newestObservedAt)) e.newestObservedAt = c.observedAt;
    calendar.get(key).set(c.month, e);
  }
  const aliasRows = fixture.root.filter(r => !byCode.has(r.destination) && byAirport.get(r.destination)).map(r => r.destination);
  return { tpOut, tpOutCount, tpRet: null, tpRetCount, calendar, scheduled: null, aliasCodes: [...new Set(aliasRows)] };
}

function storeReturnsFrom(rows, nowMs, freshDays = 7) {
  const out = new Map();
  for (const r of rows) out.set(r.market + '|' + r.month, !r.rows ? 'missing' : nowMs - Date.parse(r.newest) <= freshDays * 86400000 ? 'fresh' : 'stale');
  return out;
}

// Set A makes a market usable at all: both directions for markets with no evidence, the return for outbound-only
// markets. Set B fills further months of usable markets. Both come from the plan's gap jobs.
function splitGaps(plan) {
  const status = new Map(plan.perMarket.map(r => [r.market, r.status]));
  const isA = j => status.get(j.market) === 'no-evidence' || (status.get(j.market) === 'outbound-only' && j.direction === 'return') || (status.get(j.market) === 'return-only' && j.direction === 'outbound');
  return { A: plan.jobs.gaps.filter(isA), B: plan.jobs.gaps.filter(j => !isA(j)) };
}

function options({ plan, A, B, months, calendarUsed = 0, billingUsed = 0, decemberRequests = 300, costPerRequestUsd }) {
  const usd = n => Math.round(n * costPerRequestUsd * 100) / 100;
  const first = months[0];
  const keyOf = j => j.from + '>' + j.to + '|' + j.month;
  const december = A.filter(j => j.month === first).slice(0, decemberRequests);
  const taken = new Set(december.map(keyOf));
  const januaryAfter = A.filter(j => !taken.has(keyOf(j)));
  // Sets B and C fill further months of markets that already work. By February the first month has started, so only
  // later months are bought.
  const februaryFill = [...plan.jobs.checkStore, ...B].filter(j => j.month > first);
  const pack = (jobs, extra = {}) => ({ requests: jobs.length, usd: usd(jobs.length), markets: new Set(jobs.map(j => j.market)).size,
    byMonth: jobs.reduce((a, j) => (a[j.month] = (a[j.month] || 0) + 1, a), {}), schedule: schedule({ requests: jobs.length }), ...extra });
  return {
    decemberSmall: pack(december, { note: `Top ${december.length} set A jobs for ${first} departures by priority, collected in December so January trips planned now have daily prices.`,
      calendarPurposeCapNeeded: calendarUsed + december.length, billingAfter: billingUsed + december.length, billingUsdAfter: usd(billingUsed + december.length) }),
    januaryFull: pack(A, { note: 'All of set A, collected from 1 January 2027 (new billing month).', budget: monthlyBudget({ purposeCap: 1500, collect: A.length }) }),
    januaryAfterDecember: pack(januaryAfter, { note: 'Set A less what the December option collected.', budget: monthlyBudget({ purposeCap: 1500, collect: januaryAfter.length }) }),
    februaryFill: pack(februaryFill, { note: 'Sets C (store-checked returns) and B (further outbound months), later months only.', budget: monthlyBudget({ purposeCap: 1500, collect: februaryFill.length }) }),
    _jobs: { decemberSmall: december, januaryFull: A, januaryAfterDecember: januaryAfter, februaryFill }
  };
}

if (require.main === module) {
  const a = args(process.argv.slice(2));
  if (!a.fixture || !a.fares) { console.error('Usage: --fixture <replay.json> --fares <toronto-fares.json> [--flags f] [--months m1,m2,m3] [--now iso] [--out file]'); process.exit(2); }
  const repo = path.resolve(__dirname, '../../..');
  const fixture = JSON.parse(fs.readFileSync(a.fixture, 'utf8'));
  const fx = Array.isArray(fixture) ? fixture[0] : fixture;
  const fares = JSON.parse(fs.readFileSync(a.fares, 'utf8'));
  const markets = loadMarkets(repo, a.flags);
  const months = String(a.months || '2027-01,2027-02,2027-03').split(',');
  const nowMs = a.now ? Date.parse(a.now) : fx.now;
  const evidence = evidenceFrom({ fixture: fx, fares, markets });
  if (a['store-returns']) evidence.storeReturns = storeReturnsFrom(JSON.parse(fs.readFileSync(a['store-returns'], 'utf8')), nowMs);
  if (a.scheduled) evidence.scheduled = new Set(JSON.parse(fs.readFileSync(a.scheduled, 'utf8')).routes.map(r => r.airport));
  const plan = buildPlan({ origin: 'YTO', originAirport: 'YYZ', markets, evidence, months, nowMs });
  const { A, B } = splitGaps(plan);
  const opt = options({ plan, A, B, months, calendarUsed: Number(a['calendar-used'] || 0), billingUsed: Number(a['billing-used'] || 0),
    decemberRequests: Number(a['december-requests'] || 300), costPerRequestUsd: plan.costPerRequestUsd });
  const { _jobs, ...optionSummary } = opt;
  const out = { id: 'GV-REC-V2-V49-CALENDAR-MANIFEST', dryRun: true, builtAt: new Date().toISOString(), evidenceAsOf: new Date(nowMs).toISOString(),
    sources: { fixture: path.basename(a.fixture), fares: path.basename(a.fares), storeReturns: a['store-returns'] ? path.basename(a['store-returns']) : null, scheduled: a.scheduled ? path.basename(a.scheduled) : null },
    ...plan,
    sets: { A: { requests: A.length, usd: Math.round(A.length * plan.costPerRequestUsd * 100) / 100, markets: new Set(A.map(j => j.market)).size }, B: { requests: B.length, usd: Math.round(B.length * plan.costPerRequestUsd * 100) / 100 } },
    options: optionSummary,
    timing: { setA: schedule({ requests: A.length }), setAPlusC: schedule({ requests: A.length + plan.checkStore.requests }), intercity: schedule({ requests: plan.intercity.requests }) } };
  const file = a.out || path.join(repo, '.cache', 'v49-calendar-manifest.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  const eventsDir = a.events === true || !a.events ? path.join(repo, '.cache', 'v49-calendar-events') : a.events;
  for (const [name, jobs] of Object.entries(_jobs)) {
    const dir = path.join(eventsDir, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) if (/^event-\d+\.json$/.test(f)) fs.unlinkSync(path.join(dir, f));
    invocationEvents(jobs).forEach((e, i) => fs.writeFileSync(path.join(dir, `event-${String(i + 1).padStart(3, '0')}.json`), JSON.stringify(e)));
  }
  const { jobs, perMarket, ...summary } = out;
  const { options: o, timing, ...rest } = summary;
  console.log(JSON.stringify({ ...rest, options: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { ...v, schedule: { invocations: v.schedule.invocations, days: v.schedule.days } }])),
    timing: Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, { invocations: v.invocations, days: v.days }])), topMarkets: perMarket.slice(0, 15).map(r => `${r.market} ${r.status} p${r.priority}`) }, null, 1));
}

module.exports = { loadMarkets, evidenceFrom, storeReturnsFrom, splitGaps, options };
