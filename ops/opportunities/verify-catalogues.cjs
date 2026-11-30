#!/usr/bin/env node
'use strict';
// Read-only verification of published opportunity catalogues (local directory or S3 bucket):
// every supported origin's CURRENT pointer, manifest freshness, chunk checksums, counts, and
// with --snapshot <inputs.json.gz> that EVERY leg of every itinerary is a fare row present in
// the collector inputs (no destination pair exists that the data did not produce).
//   node ops/opportunities/verify-catalogues.cjs --dir .cache/opportunities [--snapshot snap.json.gz] [--now ISO]
//   node ops/opportunities/verify-catalogues.cjs --bucket <name> [--prefix opportunities] [--require YTO,LON]   (S3 GetObject/ListBucket only)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const R = path.resolve(__dirname, '../..');
const S = require(R + '/backend/services/domain/opportunities/opportunity-catalogue-store');
const W = require(R + '/backend/services/domain/opportunities/opportunity-world');
const G = require(R + '/backend/services/domain/opportunities/opportunity-generator');
const E = require(R + '/backend/services/domain/opportunities/opportunity-engine');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };

(async () => {
  const backend = arg('bucket') ? S.s3Backend({ bucket: arg('bucket') }) : S.fileBackend(path.resolve(arg('dir', path.join(R, '.cache/opportunities'))));
  const store = S.catalogueStore(backend, { prefix: arg('prefix', 'opportunities') });
  const snapshot = arg('snapshot') ? JSON.parse(zlib.gunzipSync(fs.readFileSync(arg('snapshot')))) : null;
  const now = Date.parse(arg('now', snapshot?.takenAt || new Date().toISOString()));
  const fareKeys = snapshot ? new Set(W.snapshotFares(snapshot).map(f => `${f.origin}>${f.destination}|${String(f.departureDate).slice(0, 10)}`)) : null;
  const origins = G.supportedOrigins(snapshot ? E.buildLegIndex(W.snapshotFares(snapshot), { now }) : { byFrom: new Map() });
  // Data-retention allowlist: catalogues hold only derived planning fields (city metadata from the
  // registry, modelled per-room nightly cost, collector fare rows). No hotel IDs, provider
  // rates, booking tokens, live-check data or personal data.
  const CITY_FIELDS = new Set(['code', 'cityId', 'name', 'countryCode', 'region', 'cluster', 'lat', 'lon', 'nightlyUsd', 'hotelSource', 'stayMin', 'stayMax', 'quality', 'wow']);
  const fieldViolations = [];
  const report = { supportedOrigins: origins.length, published: 0, missing: [], expired: [], errors: [], groups: 0, pairs: 0, triples: 0, legsChecked: 0, legsWithoutInputFare: 0, destinations: new Set(), origins: [] };
  for (const o of origins) {
    let cat;
    try { cat = await store.load(o.homeCode, { now }); } catch (e) { report.errors.push({ origin: o.homeCode, error: e.message }); continue; }
    if (!cat) { report.missing.push({ origin: o.homeCode, firstLegs: o.firstLegs }); continue; }
    if (cat.expired) { report.expired.push(o.homeCode); continue; }
    report.published++;
    for (const c of cat.cities.values()) for (const k of Object.keys(c)) if (!CITY_FIELDS.has(k)) fieldViolations.push(`${o.homeCode}:${k}`);
    let unbacked = 0;
    for (const g of cat.groups.values()) {
      report.groups++; g.size === 2 ? report.pairs++ : report.triples++;
      for (const v of g.variants.values()) for (const l of v.legs) {
        report.legsChecked++; report.destinations.add(l.to);
        if (fareKeys && !fareKeys.has(`${l.from}>${l.to}|${E._internal.isoDay(l.day)}`)) { unbacked++; report.legsWithoutInputFare++; }
      }
    }
    report.origins.push({ origin: o.homeCode, groups: cat.groups.size, version: cat.manifest.version, builtAt: cat.manifest.builtAt, expiresAt: cat.manifest.expiresAt, droppedStale: cat.droppedStale, unbackedLegs: unbacked });
  }
  report.destinations = report.destinations.size;
  const missingWithData = report.missing.filter(m => m.firstLegs >= G.LIMITS.minFirstLegs);
  // Missing origins with fares are a warning: the generator skips origins where no trip fits
  // (its run report lists them as no-opportunities); errors, expiry and unbacked legs fail.
  report.fieldViolations = fieldViolations.slice(0, 20);
  const required = arg('require') ? arg('require').split(',').map(x => x.trim()).filter(Boolean) : [];
  report.requiredMissing = required.filter(c => !report.origins.some(x => x.origin === c));
  report.ok = !report.errors.length && !report.expired.length && report.legsWithoutInputFare === 0 && !fieldViolations.length && !report.requiredMissing.length;
  report.missingWithEnoughData = missingWithData.length;
  console.log(JSON.stringify({ ...report, origins: report.origins.slice(0, 15), originsListed: report.origins.length, missing: report.missing.slice(0, 15), missingCount: report.missing.length }, null, 2));
  process.exitCode = report.ok ? 0 : 1;
})().catch(e => { console.error(e); process.exit(2); });
