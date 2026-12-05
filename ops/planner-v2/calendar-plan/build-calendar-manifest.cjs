#!/usr/bin/env node
'use strict';
// GV-REC-V2-V49 task B: build the dry-run Ignav calendar manifest for one origin from local read-only snapshots.
// No provider, AWS or network call. Output goes to .cache/ (or --out) and is not tracked by Git.
//
//   node ops/planner-v2/calendar-plan/build-calendar-manifest.cjs --fixture <replay.json> --fares <toronto-fares.json>
//     --flags <prod-flags.json> [--months 2027-01,2027-02,2027-03] [--out .cache/v49-calendar-manifest.json]
//
// --fixture  offline replay fixture (root = origin outbound Travelpayouts rows by month; calendar = Ignav cells)
// --fares    audit snapshot of the origin's fare partitions (per destination: outbound and return month counts)
// --flags    non-secret production flag values used for the eligibility predicate (same as the V48 audit)
const fs = require('fs'), path = require('path');
const { buildPlan, schedule } = require('./calendar-gap-plan.cjs');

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
  const plan = buildPlan({ origin: 'YTO', originAirport: 'YYZ', markets, evidence: evidenceFrom({ fixture: fx, fares, markets }), months, nowMs });
  const out = { id: 'GV-REC-V2-V49-CALENDAR-MANIFEST', dryRun: true, builtAt: new Date().toISOString(), evidenceAsOf: new Date(nowMs).toISOString(),
    sources: { fixture: path.basename(a.fixture), fares: path.basename(a.fares) },
    ...plan,
    timing: { gaps: schedule({ requests: plan.gaps.requests }), gapsPlusCheckStore: schedule({ requests: plan.gaps.requests + plan.checkStore.requests }), intercity: schedule({ requests: plan.intercity.requests }) } };
  const file = a.out || path.join(repo, '.cache', 'v49-calendar-manifest.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  const { jobs, perMarket, ...summary } = out;
  console.log(JSON.stringify({ ...summary, topMarkets: perMarket.slice(0, 15).map(r => `${r.market} ${r.status} p${r.priority}`) }, null, 1));
}

module.exports = { loadMarkets, evidenceFrom };
