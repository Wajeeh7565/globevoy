'use strict';
// Catalogue build after a successful collector refresh.
//   1. Read the collector's own progress record (META#job / full-pass). Build only when its
//      pass has completedAt, no lastError, and is newer than the last build (S3 builder state).
//   2. Bounded read-only expansion of every reachable origin (opportunity-inputs.js).
//   3. Generate and publish catalogues (opportunity-generator.js), most popular origins first.
//   4. Record the run (_builder/LAST.json and _builder/runs/<ts>.json) in the catalogue store.
// Never writes to DynamoDB; never calls a paid provider. Uncalibrated: no price model is used.
const store = require('../fare-map/fare-map-store');
const inputs = require('./opportunity-inputs');
const generator = require('./opportunity-generator');
const world = require('./opportunity-world');

async function readJson(backend, key) { const r = await backend.get(key); return r ? JSON.parse(r.body.toString('utf8')) : null; }

// deps: {dynamo, backend (catalogue S3/file backend), catalogues (catalogueStore), env, now,
//        popularity, limits:{expansion, generation}, priceIndexLoader, prefix, force, log}
async function runBuild(deps) {
  if (typeof deps.priceIndexLoader !== 'function') throw new Error('runBuild needs deps.priceIndexLoader');
  const { dynamo, backend, catalogues, env = process.env, now = Date.now(), popularity = {}, limits = {}, force = false, log = () => {}, prefix = 'opportunities' } = deps;
  const stateKey = `${prefix}/_builder/LAST.json`;
  // The EC2 collector runs `run-full-pass.cjs --worldwide`, which records its progress under
  // META#job / full-pass-worldwide (a new pass clears completedAt when it starts).
  const triggerKey = String(env.FARE_MAP_OPPORTUNITY_TRIGGER || 'full-pass-worldwide').trim();
  const pass = await store.readMeta(triggerKey, { env, dynamo: inputs._internal.readOnlyClient(dynamo, { calls: 0, rcu: 0, pace: async () => {} }) });
  const passInfo = pass ? { key: triggerKey, startedAt: pass.startedAt || null, completedAt: pass.completedAt || null, lastError: pass.lastError || null, progress: pass.tasksTotal ? `${pass.index || 0}/${pass.tasksTotal}` : null } : { key: triggerKey };
  if (pass && !pass.completedAt && !pass.lastError && pass.startedAt) return { built: false, reason: 'collector-pass-running', pass: passInfo };
  if (!pass?.completedAt || pass.lastError) return { built: false, reason: 'collector-pass-not-complete', pass: passInfo };
  const last = await readJson(backend, stateKey);
  if (!force && last?.collectorCompletedAt && Date.parse(last.collectorCompletedAt) >= Date.parse(pass.completedAt)) return { built: false, reason: 'catalogues-current', collectorCompletedAt: pass.completedAt, lastBuiltAt: last.builtAt };
  const I = require('../fare-map/fare-map-optimizer.js')._internal;
  const eligibleCodes = new Set(I.rows().filter(I.eligible).map(I.code).filter(Boolean));
  const seeds = [...new Set(I.rows().filter(r => r?.unifiedRegistry?.origin?.eligible).flatMap(r => [I.code(r), ...(r.unifiedRegistry.origin.airportCodes || [])]).filter(c => /^[A-Z]{3}$/.test(c || '')))];
  const snapshot = await inputs.expandSnapshot({ dynamo, env, now, seeds, eligible: c => eligibleCodes.has(c), limits: limits.expansion, log,
    // Injected by the caller (ops/opportunities/run-after-collector.cjs): the trip search stays
    // the only backend reader of Price Index summaries.
    loadPriceIndex: deps.priceIndexLoader });
  const report = await generator.generate({ fares: world.snapshotFares(snapshot), priceIndex: new Map(snapshot.priceIndex.map(x => [x.cityId, x])), catalogues, now, model: null, popularity, limits: limits.generation, log });
  const run = { builtAt: new Date(now).toISOString(), collectorCompletedAt: pass.completedAt, expansion: { coverage: snapshot.coverage, usage: snapshot.usage },
    generation: { supported: report.supported, built: report.built.length, published: report.built.filter(b => b.published).length, skipped: report.skipped.length, stoppedBy: report.stoppedBy, ms: report.ms } };
  await backend.put(`${prefix}/_builder/runs/${run.builtAt.replace(/[:.]/g, '-')}.json`, Buffer.from(JSON.stringify({ ...run, origins: report.built })));
  // A partial expansion still publishes what it built, but does not mark the pass as done,
  // so the next boot tries again.
  if (snapshot.coverage.complete) await backend.put(stateKey, Buffer.from(JSON.stringify(run)));
  return { built: true, ...run };
}

module.exports = { runBuild };
