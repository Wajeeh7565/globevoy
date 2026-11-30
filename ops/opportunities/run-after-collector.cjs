#!/usr/bin/env node
'use strict';
// Runs on the collector machine after a successful pass (ops/fare-map/ec2/globevoy-fare-map.service,
// only with FARE_MAP_OPPORTUNITY_BUILD=on in fare-map.env). Reads DynamoDB read-only, writes S3.
//   node ops/opportunities/run-after-collector.cjs               build if the collector pass is newer
//   node ops/opportunities/run-after-collector.cjs --plan        estimate the expansion, no AWS call
//   node ops/opportunities/run-after-collector.cjs --force       rebuild even if current
//   Supervised first build (writes only under a prefix the Lambda never reads):
//   node ops/opportunities/run-after-collector.cjs --supervised [--prefix opportunities-firstrun]
//     [--max-calls 15000] [--rcu-per-sec 200] [--max-origins 50]
//   then: node ops/opportunities/verify-catalogues.cjs --bucket <bucket> --prefix opportunities-firstrun
// Settings (environment): FARE_MAP_TABLE, AWS_REGION, FARE_MAP_OPPORTUNITY_BUCKET,
// FARE_MAP_OPPORTUNITY_PREFIX (default opportunities), FARE_MAP_OPPORTUNITY_BUILD=on,
// optional OPPORTUNITY_POPULARITY_FILE (JSON {origin: searches}).
const fs = require('fs');
const path = require('path');
const R = path.resolve(__dirname, '../..');
const inputs = require(R + '/backend/services/domain/opportunities/opportunity-inputs');
const has = f => process.argv.includes(f);

(async () => {
  if (has('--plan')) {
    const I = require(R + '/backend/services/domain/fare-map/fare-map-optimizer.js')._internal;
    const codes = new Set([...I.rows().filter(r => r?.unifiedRegistry?.origin?.eligible).map(I.code), ...I.rows().filter(I.eligible).map(I.code)].filter(Boolean)).size;
    const i = process.argv.indexOf('--snapshot');
    const snapshot = i > 0 ? JSON.parse(require('zlib').gunzipSync(fs.readFileSync(process.argv[i + 1]))) : null;
    console.log(JSON.stringify({ plan: inputs.planExpansion({ codes, snapshot }), limits: inputs.LIMITS, awsCallsMade: 0 }, null, 2));
    return;
  }
  if (String(process.env.FARE_MAP_OPPORTUNITY_BUILD || '').trim().toLowerCase() !== 'on') { console.log(JSON.stringify({ component: 'opportunity-builder', event: 'skipped', reason: 'FARE_MAP_OPPORTUNITY_BUILD is not on' })); return; }
  const bucket = String(process.env.FARE_MAP_OPPORTUNITY_BUCKET || '').trim();
  if (!bucket || !process.env.FARE_MAP_TABLE) throw new Error('FARE_MAP_OPPORTUNITY_BUCKET and FARE_MAP_TABLE are required');
  const S = require(R + '/backend/services/domain/opportunities/opportunity-catalogue-store');
  const { runBuild } = require(R + '/backend/services/domain/opportunities/opportunity-builder');
  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const argv = process.argv, opt = (n, d) => { const i = argv.indexOf(n); return i > 0 ? argv[i + 1] : d; };
  const supervised = has('--supervised');
  const prefix = opt('--prefix', supervised ? 'opportunities-firstrun' : String(process.env.FARE_MAP_OPPORTUNITY_PREFIX || 'opportunities'));
  if (supervised && prefix === String(process.env.FARE_MAP_OPPORTUNITY_PREFIX || 'opportunities')) throw new Error('--supervised must not write the live prefix');
  const limits = { expansion: { ...(supervised ? { maxCalls: 15000, rcuPerSec: 200 } : {}), ...(opt('--max-calls') ? { maxCalls: Number(opt('--max-calls')) } : {}), ...(opt('--rcu-per-sec') ? { rcuPerSec: Number(opt('--rcu-per-sec')) } : {}) },
    generation: opt('--max-origins') ? { maxOrigins: Number(opt('--max-origins')) } : {} };
  const backend = S.s3Backend({ bucket });
  const popularity = process.env.OPPORTUNITY_POPULARITY_FILE ? JSON.parse(fs.readFileSync(process.env.OPPORTUNITY_POPULARITY_FILE, 'utf8')) : {};
  // Price Index summaries (PI#city) through the existing read-only loader.
  const priceIndexLoader = db => require(R + '/backend/services/domain/pricing/hotel-price-index/store').loadAll({ env: { ...process.env, PRICE_INDEX_STORAGE: 'on', PRICE_INDEX_PLANNING: 'on' }, dynamo: db, fresh: true });
  const result = await runBuild({ dynamo: new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-2' }), backend, priceIndexLoader, catalogues: S.catalogueStore(backend, { prefix }), prefix, popularity, limits, force: has('--force') || supervised,
    log: m => console.log(JSON.stringify({ component: 'opportunity-builder', event: 'progress', message: m })) });
  console.log(JSON.stringify({ component: 'opportunity-builder', event: result.built ? 'finished' : 'skipped', ...result }));
})().catch(e => { console.error(JSON.stringify({ component: 'opportunity-builder', event: 'crashed', message: e.message })); process.exitCode = 1; });
