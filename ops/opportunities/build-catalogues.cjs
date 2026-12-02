#!/usr/bin/env node
'use strict';
// Build opportunity catalogues from a recorded fare snapshot (ops/fare-map/record-snapshot.mjs).
// Offline by default: writes to a local directory. S3 publication only with --bucket (needs
// credentials and the bucket; not used in development).
//   node ops/opportunities/build-catalogues.cjs --fare-snapshot snap.json.gz [--out .cache/opportunities]
//     [--bucket name] [--popularity counts.json] [--truth flight-truth.json] [--origins YTO,LON]
//     [--max-origins 50] [--time-budget-ms 900000] [--max-states 20000000]
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const R = path.resolve(__dirname, '../..');
const S = require(R + '/backend/services/domain/opportunities/opportunity-catalogue-store');
const E = require(R + '/backend/services/domain/opportunities/opportunity-engine');
const W = require(R + '/backend/services/domain/opportunities/opportunity-world');
const G = require(R + '/backend/services/domain/opportunities/opportunity-generator');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const snap = arg('fare-snapshot'); if (!snap) { console.error('--fare-snapshot required'); process.exit(2); }
const b = JSON.parse(zlib.gunzipSync(fs.readFileSync(snap)));
const backend = arg('bucket') ? S.s3Backend({ bucket: arg('bucket') }) : S.fileBackend(path.resolve(arg('out', path.join(R, '.cache/opportunities'))));
const limits = {};
if (arg('max-origins')) limits.maxOrigins = Number(arg('max-origins'));
if (arg('time-budget-ms')) limits.timeBudgetMs = Number(arg('time-budget-ms'));
if (arg('max-states')) limits.maxStatesPerOrigin = Number(arg('max-states'));
(async () => {
  const report = await G.generate({
    fares: W.snapshotFares(b), priceIndex: new Map(b.priceIndex.map(x => [x.cityId, x])), catalogues: S.catalogueStore(backend), now: Date.parse(arg('now', b.takenAt)),
    model: arg('truth') ? E.uncertaintyModel(JSON.parse(fs.readFileSync(arg('truth'), 'utf8'))) : null,
    popularity: arg('popularity') ? JSON.parse(fs.readFileSync(arg('popularity'), 'utf8')) : {}, limits,
    origins: arg('origins') ? arg('origins').split(',') : null, log: m => process.stderr.write(m + '\n')
  });
  console.log(JSON.stringify(report, null, 2));
})().catch(e => { console.error(e); process.exit(1); });
