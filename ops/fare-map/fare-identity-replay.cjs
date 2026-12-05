#!/usr/bin/env node
'use strict';
// GV-REC-V2-V50: offline before/after for FARE_MAP_METRO_FARE_IDENTITY (fare-city-codes.js).
//
//   node ops/fare-map/fare-identity-replay.cjs <fixture.json> [--env <flags.json>] [--out <report.json>]
//
// <fixture.json> is the local Toronto replay fixture (gv-replay-yto-20261204.json: { now, root, partitions,
// queries }), kept outside Git. --env takes a JSON object of non-secret engine flags (for example production's
// FARE_MAP_* and PLANNER_V2_* values). Keys naming tables, buckets or prefixes are ignored so nothing is read
// from AWS. Nothing is written except the optional report. No provider request is made.
const fs = require('fs'), path = require('path');
const opt = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const ids = require('../../backend/services/domain/fare-map/fare-city-codes');
const I = opt._internal;

const argv = process.argv.slice(2), arg = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const file = argv[0];
if (!file || file.startsWith('--')) { console.error('usage: fare-identity-replay.cjs <fixture.json> [--env flags.json] [--out report.json]'); process.exit(2); }
let fx = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(fx)) fx = fx[0];
const now = fx.now || Date.parse('2026-12-04T12:00:00Z');
const rawEnv = arg('--env') ? JSON.parse(fs.readFileSync(arg('--env'), 'utf8')) : {};
const baseEnv = {};
for (const [k, v] of Object.entries(rawEnv)) if (!/TABLE|BUCKET|PREFIX|ROUTE_DATES|KEY|SECRET|TOKEN|HASH|SUBS/.test(k)) baseEnv[k] = String(v);
Object.assign(baseEnv, { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_REQUIRE_LIVE: 'false' });

const rows = [...(fx.root || []), ...(fx.partitions || [])];
const byPartition = new Map();
for (const r of rows) { const k = r.partition || `${r.origin}#${r.month}`; if (!byPartition.has(k)) byPartition.set(k, []); byPartition.get(k).push(r); }
const readRoutes = async (o, m) => (byPartition.get(`${o}#${m}`) || []).map(r => ({ ...r }));

// 1. Evidence coverage over eligible markets (by market code, before and after).
const elig = I.rows().filter(I.eligible), markets = new Set(elig.map(I.code));
const origin = fx.origin || 'YTO', home = new Set([origin, 'YYZ', 'YTZ', 'YHM']);
function coverage(on) {
  const res = on ? ids.resolver(elig.filter(r => I.code(r) !== origin), I.code, { FARE_MAP_METRO_FARE_IDENTITY: 'on' }, [...home]) : null;
  const norm = list => (res ? ids.normalizeRows(list, res) : list);
  const out = new Set(), back = new Set(), viaCityCode = new Set();
  for (const [k, list] of byPartition) {
    for (const f of norm(list)) {
      if (home.has(f.origin) && markets.has(f.destination)) { out.add(f.destination); if (f.fareCodeKind) viaCityCode.add(f.destination); }
      if (home.has(f.destination) && markets.has(f.origin)) back.add(f.origin);
    }
  }
  const two = [...out].filter(m => back.has(m)).length;
  return { eligibleMarkets: markets.size, outbound: out.size, twoWay: two, outboundOnly: out.size - two, noOutbound: markets.size - out.size, outboundViaCityCode: [...viaCityCode].sort() };
}

const AFFECTED = new Set(Object.values(ids.FARE_CITY_CODES).map(e => e.market));
const citiesOf = t => (t.stops || []).map(s => s.airportCode || s.code || s.cityCode).filter(Boolean);
async function runV1(q, on) {
  const env = { ...baseEnv, ...(on ? { FARE_MAP_METRO_FARE_IDENTITY: 'on' } : {}) };
  const r = await opt.search({ origin: 'Toronto (YYZ)', budget: q.budgetCad, currency: 'CAD', adults: q.adults || 1 }, { env, now, readRoutes, timeBudgetMs: 20000 });
  const tours = r.tours || [], pool = r.pool || r.candidatePool || [];
  const cities = new Set(tours.flatMap(t => (t.stops || []).map(s => s.cityCode || s.airportCode)));
  const poolCities = new Set(pool.flatMap(t => (t.stops || []).map(s => s.cityCode || s.airportCode)));
  return { tours: tours.length, tourCities: [...cities].sort(), poolTrips: pool.length, poolCities: poolCities.size,
    affectedInTours: [...cities].filter(c => AFFECTED.has(c)), affectedInPool: [...poolCities].filter(c => AFFECTED.has(c)),
    examinedEdges: r.diagnostics?.examinedEdges, reads: r.diagnostics?.reads, eligibleCities: r.diagnostics?.eligibleCities, fareIdentity: r.diagnostics?.fareIdentity || null, reason: r.reason || null };
}
async function runV2(q, on) {
  const env = { ...baseEnv, PLANNER_V2_DEADLINE_MS: '10000', ...(on ? { FARE_MAP_METRO_FARE_IDENTITY: 'on' } : {}) };
  const r = await v2.runV2({ origin: 'Toronto (YTO)', budget: q.budgetCad, currency: 'CAD', adults: q.adults || 1 }, { env, now, readRoutes });
  const ranked = r.ranked || [];
  const cities = new Set(ranked.flatMap(t => t.cities || []));
  return { ranked: ranked.length, distinctCities: cities.size, affected: [...cities].filter(c => AFFECTED.has(c)).sort(),
    tripsWithAffected: ranked.filter(t => (t.cities || []).some(c => AFFECTED.has(c))).length, partitions: r.reads?.partitions, fareIdentity: r.reads?.fareIdentity || null, coverageCodes: r.coverage ?? null };
}

(async () => {
  const report = { fixture: path.basename(file), now: new Date(now).toISOString(), coverage: { off: coverage(false), on: coverage(true) }, v1: [], v2: [] };
  for (const q of fx.queries || [{ id: 'cad2500', budgetCad: 2500 }]) {
    report.v1.push({ query: q.id, off: await runV1(q, false), on: await runV1(q, true) });
    report.v2.push({ query: q.id, off: await runV2(q, false), on: await runV2(q, true) });
  }
  const text = JSON.stringify(report, null, 1);
  if (arg('--out')) fs.writeFileSync(arg('--out'), text);
  console.log(text);
})().catch(e => { console.error(e); process.exit(1); });
