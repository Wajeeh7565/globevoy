#!/usr/bin/env node
'use strict';
// GV-REC-V2-V49 task C: read-only accommodation coverage audit for the eligible destination markets.
// No provider, AWS or network call. Reads local snapshots only and prints COUNTS and city lists, never a price.
//
//   node ops/nuitee/accommodation-coverage-audit.cjs --snapshot <fare-snapshot.json.gz> --classes <dest-classes.json>
//     --reconcile <reconcile.json> --flags <prod-flags.json> [--now 2026-12-04T12:00:00Z] [--retention-days 35]
//     [--origin YTO] [--out .cache/v49-accommodation-coverage.json]
//
// --snapshot   read-only recording of what the trip search reads (record-snapshot.mjs); uses priceIndex[] and memory[]
// --classes    V48 audit: Toronto destination classes (estimate-only and dynamic rows with their fare months)
// --reconcile  V48 audit: market codes with two-way, outbound-only and no Toronto fare evidence
// --flags      non-secret production flag values used for the eligibility predicate
//
// Four kinds of evidence are kept apart:
//   mapping    a static provider mapping of the city (Agoda status in provider-mappings-1000-668b.json). Nuitée has no
//              stored city mapping: live rate requests resolve the city by name and country at search time.
//   supply     Agoda city summary (properties, good 3-4 star hotels). Supply is not a price.
//   estimate   a Nuitée Price Index city summary (restricted; used only as a planning level, never shown as a price)
//   live       hotel price memory: cities where live Nuitée checks have been learned (ratio count only)
const fs = require('fs'), path = require('path'), zlib = require('zlib');

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i];
  return o;
}
const slug = (name, country) => `${String(name || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${String(country || '').toLowerCase()}`;
const memKey = id => String(id || '').toLowerCase().replace(/-/g, '_');

function audit({ repo, snapshot, classes, reconcile, flags, nowMs, retentionDays = 35, origin = 'YTO' }) {
  Object.assign(process.env, JSON.parse(fs.readFileSync(path.join(repo, 'backend/config/lambda-settings.json'), 'utf8')).settings, flags || {});
  const I = require(path.join(repo, 'backend/services/domain/fare-map/fare-map-optimizer'))._internal;
  const mappings = new Map(require(path.join(repo, 'backend/data/provider-mappings-1000-668b.json')).records.map(r => [r.cityId, r]));
  const ag = require(path.join(repo, 'backend/data/agoda-city-accommodation-summary.json'));
  const gi = ag.fields.indexOf('good3to4Stars');
  const rows = I.rows();
  const dynamicRows = typeof I.dynamicRows === 'function' ? I.dynamicRows(rows) : [];
  const byCity = new Map(rows.map(r => [r.unifiedRegistry?.cityId, r]));
  const dynamicByCode = new Map(dynamicRows.map(r => [I.code(r), r]));
  const dynamicIds = new Set(dynamicRows.map(r => r.unifiedRegistry?.cityId));
  // Destination markets: the eligible rows other than the origin market itself (412 for YTO on 4 December).
  const eligible = rows.filter(I.eligible).map(r => ({ market: I.code(r), cityId: r.unifiedRegistry.cityId })).filter(m => m.market !== origin);

  const pi = Array.isArray(snapshot.priceIndex) ? snapshot.priceIndex : [];
  const piIds = new Map(pi.map(p => [p.cityId, p]));
  const memory = new Set((Array.isArray(snapshot.memory) ? snapshot.memory : []).map(m => memKey(m[0])));
  const collected = pi.map(p => Date.parse(p.collectedAt)).filter(Number.isFinite).sort((a, b) => a - b);
  const expiresMs = t => t + retentionDays * 86400000;
  const unexpired = pi.filter(p => expiresMs(Date.parse(p.collectedAt)) > nowMs);

  const layer = (cityId, market) => ({
    mapping: ['reconfirmed', 'resolved', 'corrected'].some(s => String(mappings.get(cityId)?.agoda?.status || '').startsWith(s)),
    supply: (ag.cities[market]?.[gi] || 0) >= 5,
    estimate: piIds.has(cityId) && expiresMs(Date.parse(piIds.get(cityId).collectedAt)) > nowMs,
    live: memory.has(memKey(cityId))
  });
  const tally = list => {
    const t = { total: list.length, mapping: 0, supply: 0, estimate: 0, live: 0, supplyNoEstimate: 0, none: 0 };
    for (const x of list) { const l = x.layers; for (const k of ['mapping', 'supply', 'estimate', 'live']) if (l[k]) t[k]++; if (l.supply && !l.estimate) t.supplyNoEstimate++; if (!l.mapping && !l.supply && !l.estimate && !l.live) t.none++; }
    return t;
  };
  for (const m of eligible) m.layers = layer(m.cityId, m.market);
  const byMarket = new Map(eligible.map(m => [m.market, m]));
  const cohort = codes => codes.map(c => byMarket.get(c)).filter(Boolean);

  // Outside the eligible set: registry rows by code, then a name+country city id for dynamic rows.
  const outside = (cls, needReturn) => classes.per.filter(p => p.class === cls && (!needReturn || p.returnMonths > 0)).map(p => {
    const reg = rows.find(r => I.code(r) === p.code) || dynamicByCode.get(p.code);
    const cityId = reg?.unifiedRegistry?.cityId || slug(p.cityName, p.country);
    return { market: p.code, cityId, resolvedBy: reg ? 'registry' : 'name-country', layers: layer(cityId, p.code) };
  });
  const estimateOnly = outside('registry: estimate-only (not production-audited)', true);
  const dynamicAll = outside('outside registry: dynamic candidate', true);
  const dynamic = dynamicAll.filter(d => (ag.cities[d.market]?.[gi] || 0) >= 5);

  const eligibleIds = new Set(eligible.map(m => m.cityId));
  return {
    id: 'GV-REC-V2-V49-ACCOMMODATION-COVERAGE', origin, evidenceAsOf: new Date(nowMs).toISOString(), retentionDays,
    priceIndex: {
      rows: pi.length, distinctCityIds: piIds.size, sources: [...new Set(pi.map(p => p.source))],
      collectedFrom: collected.length ? new Date(collected[0]).toISOString() : null, collectedTo: collected.length ? new Date(collected.at(-1)).toISOString() : null,
      expiresAt: collected.length ? new Date(expiresMs(collected[0])).toISOString() : null, unexpiredAtEvidenceTime: unexpired.length,
      withGoodHotelLevel: pi.filter(p => p.goodHotelMedianUsd != null).length,
      matchEligibleMarket: pi.filter(p => eligibleIds.has(p.cityId)).length,
      matchRegistryNotEligible: pi.filter(p => !eligibleIds.has(p.cityId) && byCity.has(p.cityId)).length,
      matchDynamicCatalogue: pi.filter(p => !byCity.has(p.cityId) && dynamicIds.has(p.cityId)).length,
      matchNothingInRegistry: pi.filter(p => !byCity.has(p.cityId) && !dynamicIds.has(p.cityId)).length
    },
    liveMemoryCities: memory.size,
    eligible: tally(eligible),
    cohorts: {
      ignavNoFare: tally(cohort(reconcile.noFare)),
      ignavOutboundOnly: tally(cohort(reconcile.withoutReturn)),
      ignavTwoWay: tally(cohort(reconcile.withReturn)),
      estimateOnlyWithReturn: tally(estimateOnly),
      dynamicWithReturnAndSupply: tally(dynamic)
    },
    lists: {
      eligibleSupplyNoEstimate: eligible.filter(m => m.layers.supply && !m.layers.estimate).map(m => m.market).sort(),
      eligibleNoSupplyNoEstimate: eligible.filter(m => !m.layers.supply && !m.layers.estimate).map(m => m.market).sort(),
      ignavNoFareWithEstimate: cohort(reconcile.noFare).filter(m => m.layers.estimate).map(m => m.market).sort(),
      dynamicWithReturnAndSupply: dynamic.map(d => `${d.market}${d.layers.estimate ? '' : ' (no estimate)'}`).sort(),
      estimateOnlyWithReturn: estimateOnly.map(d => `${d.market}${d.layers.estimate ? '' : ' (no estimate)'}`).sort()
    }
  };
}

if (require.main === module) {
  const a = args(process.argv.slice(2));
  if (!a.snapshot || !a.classes || !a.reconcile) { console.error('Usage: --snapshot <gz> --classes <json> --reconcile <json> [--flags f] [--now iso] [--retention-days 35] [--out file]'); process.exit(2); }
  const repo = path.resolve(__dirname, '../..');
  const raw = fs.readFileSync(a.snapshot);
  const snapshot = JSON.parse(a.snapshot.endsWith('.gz') ? zlib.gunzipSync(raw) : raw);
  const out = audit({ repo, snapshot, classes: JSON.parse(fs.readFileSync(a.classes, 'utf8')), reconcile: JSON.parse(fs.readFileSync(a.reconcile, 'utf8')),
    flags: a.flags ? JSON.parse(fs.readFileSync(a.flags, 'utf8')) : null, nowMs: a.now ? Date.parse(a.now) : Date.now(), retentionDays: Number(a['retention-days'] || 35), origin: a.origin || 'YTO' });
  const file = a.out || path.join(repo, '.cache', 'v49-accommodation-coverage.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  const { lists, ...summary } = out;
  console.log(JSON.stringify(summary, null, 1));
}

module.exports = { audit, slug };
