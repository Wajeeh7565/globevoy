'use strict';
// Catalogue generation for every supported origin, most popular first, within fixed bounds.
//
// Supported origin: a registry row with origin.eligible and at least `minFirstLegs` fresh
// fares out of its codes. Order: the given popularity counts (e.g. searches per origin from
// analytics, highest first), then connectivity (fresh first legs) for origins without counts.
// Bounds: maxOrigins, a total time budget, a per-origin state limit (the engine stops and
// marks the catalogue partial), and a catalogue cap in spendable USD. One origin is held in
// memory at a time; its groups are released after publication.
const engine = require('./opportunity-engine');
const world = require('./opportunity-world');
const store = require('./opportunity-catalogue-store');

const LIMITS = Object.freeze({ maxOrigins: 3000, timeBudgetMs: 15 * 60000, maxStatesPerOrigin: 20e6, minFirstLegs: 20, capUsd: 10000 * 0.735 * 0.9 });

// Registry origins resolve once per process (the registry is static for a deployment).
let resolved = null;
function registryOrigins() {
  if (resolved) return resolved;
  const opt = require('../fare-map/fare-map-optimizer.js'), I = opt._internal, out = new Map();
  for (const row of I.rows()) {
    const u = row?.unifiedRegistry; if (!u?.origin?.eligible) continue;
    const label = `${u.displayName} (${u.origin.preferredAirportCode || I.code(row)})`;
    const origin = world.resolveOrigin(label); if (!origin || out.has(origin.homeCode)) continue;
    out.set(origin.homeCode, { ...origin, label });
  }
  return (resolved = [...out.values()]);
}
function supportedOrigins(legIndex) {
  return registryOrigins().map(o => ({ ...o, firstLegs: o.codes.reduce((n, c) => n + (legIndex.byFrom.get(c)?.length || 0), 0) }));
}

function prioritize(origins, popularity = {}) {
  const pop = o => Number(popularity[o.homeCode] ?? popularity[o.label] ?? 0) || 0;
  return origins.slice().sort((a, b) => pop(b) - pop(a) || b.firstLegs - a.firstLegs || a.homeCode.localeCompare(b.homeCode));
}

// fares: collector rows (F# and D# shapes). catalogues: a catalogueStore. model: optional
// uncertainty model (experimental). Returns a run report; never throws for one origin.
async function generate({ fares, priceIndex, catalogues, now, model = null, popularity = {}, limits = {}, origins: only = null, log = () => {}, freshness = {} }) {
  const L = { ...LIMITS, ...limits }, t0 = Date.now();
  const { cities, excluded } = world.buildCities(priceIndex);
  // Fares older than their freshness (or the retention cap) are never indexed, so a rebuild can
  // not revive an expired fare.
  const f = { ...store.FRESHNESS, ...freshness };
  const legIndex = engine.buildLegIndex(fares, { now, maxAgeMs: f.monthlyMaxAgeMs, dailyMaxAgeMs: f.dailyMaxAgeMs });
  let candidates = prioritize(supportedOrigins(legIndex), popularity);
  if (only) { const want = new Set(only); candidates = candidates.filter(o => want.has(o.homeCode) || want.has(o.label)); }
  const report = { startedAt: new Date(t0).toISOString(), limits: L, cities: cities.size, excludedCities: excluded, legs: legIndex.legs, supported: candidates.length, built: [], skipped: [], stoppedBy: null };
  for (const origin of candidates) {
    if (report.built.length >= L.maxOrigins) { report.stoppedBy = 'max-origins'; break; }
    if (Date.now() - t0 > L.timeBudgetMs) { report.stoppedBy = 'time-budget'; break; }
    if (origin.firstLegs < L.minFirstLegs) { report.skipped.push({ origin: origin.homeCode, reason: 'too-few-fresh-first-legs', firstLegs: origin.firstLegs }); continue; }
    try {
      const en = engine.enumerate({ origin, cities, legIndex, capUsd: L.capUsd, now, options: { maxStatesVisited: L.maxStatesPerOrigin } });
      if (!en.groups.size) { report.skipped.push({ origin: origin.homeCode, reason: 'no-opportunities' }); continue; }
      const ser = store.serialize({ origin, cities, groups: en.groups, model, stats: { ...en.stats, partial: en.stats.stoppedAtLimit }, inputs: { legs: legIndex.legs, capUsd: Math.round(L.capUsd), engine: engine.VERSION, retentionCapMs: f.retentionCapMs || null }, now, freshness });
      const pub = await catalogues.publish(ser, { now });
      report.built.push({ origin: origin.homeCode, groups: en.groups.size, variants: ser.manifest.counts.variants, ms: Math.round(en.stats.ms), partial: en.stats.stoppedAtLimit, gzipBytes: ser.manifest.bytes.gzip, published: pub.published, reason: pub.reason || null });
      log(`${origin.homeCode}: ${en.groups.size} groups, ${Math.round(en.stats.ms)} ms, ${pub.published ? 'published' : pub.reason}`);
    } catch (e) { report.skipped.push({ origin: origin.homeCode, reason: 'error', error: String(e.message || e) }); }
  }
  report.ms = Date.now() - t0;
  return report;
}

module.exports = { LIMITS, supportedOrigins, prioritize, generate };
