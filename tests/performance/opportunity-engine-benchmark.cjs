#!/usr/bin/env node
'use strict';
// Opportunity Engine V1 vs the bounded fare-map optimizer, offline on a recorded snapshot.
// No AWS, no provider calls. Usage:
//   node tests/performance/opportunity-engine-benchmark.cjs --fare-snapshot <snap.json.gz>
//     [--truth <flight-truth.json>] [--origins "Toronto (YYZ);London"] [--budgets 2000,3000]
//     [--adults 1,2] [--json out.json] [--store .cache/opportunities]
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const R = path.resolve(__dirname, '../..');
const E = require(R + '/backend/services/domain/opportunities/opportunity-engine');
const W = require(R + '/backend/services/domain/opportunities/opportunity-world');
const S = require(R + '/backend/services/domain/opportunities/opportunity-catalogue-store');
const opt = require(R + '/backend/services/domain/fare-map/fare-map-optimizer.js');
const { currencyToUsdRate } = require(R + '/backend/services/domain/pricing/budget-presentation');

const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const snapPath = arg('fare-snapshot'); if (!snapPath) { console.error('--fare-snapshot required'); process.exit(2); }
const origins = arg('origins', 'Toronto (YYZ);London;New York;Paris;Dubai;Sydney').split(';');
const budgets = arg('budgets', '2000,3000,4000,6000,10000').split(',').map(Number);
const adultsList = arg('adults', '1,2').split(',').map(Number);
const truth = arg('truth') ? JSON.parse(fs.readFileSync(arg('truth'), 'utf8')) : null;
const storeRoot = arg('store');
const pages = Number(arg('pages', 20)), pageSize = 3;
const usdPerCad = currencyToUsdRate('CAD');

const b = JSON.parse(zlib.gunzipSync(fs.readFileSync(snapPath)));
const now = Date.parse(b.takenAt);
const priceIndex = new Map(b.priceIndex.map(x => [x.cityId, x]));
const settings = JSON.parse(fs.readFileSync(R + '/ops/fare-map/replay-settings.json', 'utf8'));
const env = { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'snapshot', ...settings.production, ...settings.variants.release, FARE_MAP_ABROAD_BACKUPS: 'on', FARE_MAP_VISITOR_VARIETY: 'off' };
const dates = async (a, h, after) => { const d = String(after || '').slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return []; const ms = [...new Set([d.slice(0, 7), opt._internal.plus(d, 31).slice(0, 7)])]; return ms.flatMap(m => b.dates[a + '>' + h + '|' + m] || []); };

const model = E.uncertaintyModel(truth);
const tw = Date.now(); const { cities, excluded } = W.buildCities(priceIndex);
const idx = E.buildLegIndex(W.snapshotFares(b), { now });
const setupMs = Date.now() - tw;
const byCity = new Map([...cities.values()].map(c => [c.cityId, c]));
const nameToCity = new Map([...cities.values()].map(c => [c.name + '|' + c.countryCode, c]));
const r1 = x => Math.round(x * 10) / 10, pct = (a, n) => n ? Math.round(1000 * a / n) / 10 : null;

function optimizerGroups(res) {
  const built = new Set(), synthesized = new Set(), pool = [];
  for (const t of res.diagnostics.searchTrace?.completed || []) {
    if (!t.stops || t.stops.length < 2) continue;
    const ids = t.stops.map(s => nameToCity.get(s.city + '|' + s.country)?.cityId);
    if (!ids.every(Boolean)) continue;
    const k = [...ids].sort().join('+'); built.add(k);
    if (t.mirroredReturn || t.returnDate === 'estimated' || (t.dates || []).some(d => d === 'estimated')) synthesized.add(k);
  }
  for (const p of res.pool || []) pool.push({ key: p.stops.map(s => s.cityId).sort().join('+'), size: p.stops.length, usd: p.estimatedTotalUsd, usable: p.usableTripBudgetUsd, mirrored: !!p.fareMap?.mirroredReturn });
  // A group counts as real-dated if any built variant of it used real dates.
  for (const t of res.diagnostics.searchTrace?.completed || []) { if (!t.stops || t.stops.length < 2) continue; const ids = t.stops.map(s => nameToCity.get(s.city + '|' + s.country)?.cityId); if (ids.every(Boolean) && !(t.mirroredReturn || t.returnDate === 'estimated')) synthesized.delete([...ids].sort().join('+')); }
  return { built, synthesized, pool };
}

(async () => {
  const out = { snapshot: { takenAt: b.takenAt, partitions: Object.keys(b.partitions).length, dateKeys: Object.keys(b.dates).length }, engine: E.VERSION, calibrated: !!model, model, cities: cities.size, excluded, legs: idx.legs, legsDropped: idx.dropped, setupMs, usdPerCad, rows: [], origins: [] };
  const capUsd = Math.max(...budgets) * usdPerCad * 0.9;
  for (const text of origins) {
    const origin = W.resolveOrigin(text); if (!origin) { out.origins.push({ origin: text, error: 'unresolved' }); continue; }
    const firstLegs = origin.codes.reduce((n, c) => n + (idx.byFrom.get(c)?.length || 0), 0);
    if (global.gc) global.gc();
    const heap0 = process.memoryUsage().heapUsed;
    const en = E.enumerate({ origin, cities, legIndex: idx, capUsd, now });
    const heapMb = (process.memoryUsage().heapUsed - heap0) / 1e6;
    const ser = S.serialize({ origin, cities, groups: en.groups, model, stats: en.stats, inputs: { snapshot: b.takenAt, capUsd: Math.round(capUsd) }, now });
    if (storeRoot) await S.catalogueStore(S.fileBackend(path.resolve(storeRoot))).publish(ser, { now });
    const t1 = Date.now(); const round = S.deserialize(ser.manifest, ser.chunks, { now }); const loadMs = Date.now() - t1;
    const cat = { cities, groups: round.groups, model };
    out.origins.push({ origin: text, code: origin.homeCode, firstLegs, enumerate: en.stats, heapMbApprox: r1(heapMb), catalogue: ser.manifest.counts, bytes: ser.manifest.bytes, chunks: ser.manifest.chunks, loadMs, droppedStaleOnLoad: round.droppedStale });
    for (const adults of adultsList) for (const cad of budgets) {
      const budgetUsd = cad * usdPerCad;
      const t2 = Date.now(); const first = E.retrieve(cat, { budgetUsd, adults, pageSize }); const retrieveMs = Date.now() - t2;
      // Score every eligible group once for counts (retrieve's sort already did this work).
      const req = { spendUsd: budgetUsd * 0.9, party: E.party({ adults }) };
      const all = []; for (const g of cat.groups.values()) { const s = E.scoreGroup(g, req, cities, model); if (s) all.push(s); }
      const tiers = {}; for (const s of all) tiers[s.tier] = (tiers[s.tier] || 0) + 1;
      const plausible = all.filter(s => s.tier === 'robust' || s.tier === 'likely' || s.tier === 'cached-uncalibrated');
      const cs = new Set(), countries = new Set(), cpairs = new Set(), regions = {};
      let ev = { stopsKnown: 0, durationKnown: 0, dailyRows: 0, hotelIndexed: 0, complete: 0 };
      for (const s of plausible) {
        const ids = s.variant.order.map(c => cities.get(c)); ids.forEach(c => { cs.add(c.cityId); countries.add(c.countryCode); });
        cpairs.add([...new Set(ids.map(c => c.countryCode))].sort().join('+'));
        const rk = [...new Set(ids.map(c => c.region))].sort().join('+'); regions[rk] = (regions[rk] || 0) + 1;
        const e = E.evidence(s.variant, cities); for (const k of Object.keys(ev)) ev[k] += Number(e[k]);
      }
      for (const k of Object.keys(ev)) ev[k] = pct(ev[k], plausible.length);
      // Americas / Caribbean (abroad): groups entirely in the Americas, and groups with a Caribbean stop.
      const americasOf = list => { const am = list.filter(s => s.variant.order.every(c => ['latin-america', 'north-america'].includes(cities.get(c).region))); return { groups: am.length, pairs: am.filter(s => s.group.size === 2).length, triples: am.filter(s => s.group.size === 3).length, caribbean: list.filter(s => s.variant.order.some(c => cities.get(c).cluster.includes('caribbean'))).length, mexicoCentral: list.filter(s => s.variant.order.some(c => /mexico|central-america/.test(cities.get(c).cluster))).length, southAmerica: list.filter(s => s.variant.order.some(c => cities.get(c).cluster.includes('south-america'))).length, cities: new Set(am.flatMap(s => s.variant.order)).size }; };
      const americas = { cached: americasOf(all), plausible: americasOf(plausible) };
      // Shuffle simulation: `pages` pages of 3 with history.
      const seen = []; let shown = 0, restarts = 0; const distinct = new Set(); let overSpendP50 = 0, overSpendCached = 0;
      for (let p = 0; p < pages; p++) {
        const r = E.retrieve(cat, { budgetUsd, adults, pageSize, seen }); if (r.cycleRestarted) { restarts++; seen.length = 0; }
        for (const s of r.page) { shown++; distinct.add(s.group.id); seen.push(s.group.id); if (s.cost.cached > r.spendUsd + 1e-6) overSpendCached++; if (s.cost.p50 != null && s.cost.p50 > r.spendUsd) overSpendP50++; }
      }
      // Optimizer on the same snapshot.
      const t3 = Date.now();
      const res = await opt.search({ origin: text, budget: cad, currency: 'CAD', adults }, { env, now, readRoutes: async (o, m) => b.partitions[o + '|' + m] || [], routeDates: dates, legDates: dates, hotelRatios: new Map(b.memory), priceIndex, allowCityExpansion: true, traceSearch: true });
      const optMs = Date.now() - t3;
      const og = optimizerGroups(res);
      const amKeys = new Set([...og.built].filter(k => k.split('+').every(id => ['latin-america', 'north-america'].includes(byCity.get(id)?.region))));
      const engineKeys = new Set(all.map(s => s.group.key)), plausibleKeys = new Set(plausible.map(s => s.group.key));
      const robustKeys = new Set(all.filter(s => s.tier === 'robust').map(s => s.group.key));
      const missed = [...plausibleKeys].filter(k => !og.built.has(k));
      const optOnly = [...og.built].filter(k => !engineKeys.has(k));
      const poolMulti = og.pool.filter(p => p.size >= 2);
      out.rows.push({
        origin: text, adults, cad, spendUsd: Math.round(req.spendUsd),
        engine: {
          groupsCached: all.length, pairs: all.filter(s => s.group.size === 2).length, triples: all.filter(s => s.group.size === 3).length,
          tiers, plausible: plausible.length, plausiblePairs: plausible.filter(s => s.group.size === 2).length, plausibleTriples: plausible.filter(s => s.group.size === 3).length,
          robust: robustKeys.size, cities: cs.size, countries: countries.size, countryCombos: cpairs.size, regionCombos: Object.keys(regions).length, regions,
          evidencePct: ev, retrieveMs, americas,
          shuffle: { pages, shown, distinct: distinct.size, repeatPct: pct(shown - distinct.size, shown), cycleRestarts: restarts },
          budget: { pageOverSpendCached: overSpendCached, pageOverSpendP50: overSpendP50 },
          topPage: first.page.map(s => ({ route: s.variant.order.join('-'), tier: s.tier, cachedUsd: Math.round(s.cost.cached), p50Usd: s.cost.p50 && Math.round(s.cost.p50), p75Usd: s.cost.p75 && Math.round(s.cost.p75), nights: s.variant.nights, score: Math.round(s.score * 1000) / 1000 }))
        },
        optimizer: {
          ms: optMs, builtMultiGroups: og.built.size, pool: og.pool.length, poolMulti: poolMulti.length, poolDistinct: new Set(og.pool.map(p => p.key)).size,
          poolOverUsable: og.pool.filter(p => p.usd > p.usable + 1e-6).length, poolMirrored: og.pool.filter(p => p.mirrored).length,
          plausibleRecallPct: pct(plausible.length - missed.length, plausible.length), robustBuilt: [...robustKeys].filter(k => og.built.has(k)).length,
          builtSynthesizedDates: og.synthesized.size, builtAmericas: amKeys.size, builtAmericasRealDates: [...amKeys].filter(k => !og.synthesized.has(k)).length, builtNotInEngine: optOnly.length, builtNotInEngineSynthesized: optOnly.filter(k => og.synthesized.has(k)).length, builtNotInEngineSample: optOnly.slice(0, 5)
        },
        missedByOptimizer: { plausible: missed.length, robust: [...robustKeys].filter(k => !og.built.has(k)).length, sample: missed.slice(0, 8) }
      });
      process.stderr.write(`${text} x${adults} C$${cad}: engine ${all.length} cached / ${plausible.length} plausible / ${robustKeys.size} robust | optimizer built ${og.built.size}, pool ${og.pool.length} (${optMs} ms)\n`);
    }
  }
  const json = JSON.stringify(out, null, 2);
  if (arg('json')) fs.writeFileSync(arg('json'), json); else console.log(json);
})().catch(e => { console.error(e); process.exit(1); });
