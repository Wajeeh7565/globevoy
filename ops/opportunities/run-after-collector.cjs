#!/usr/bin/env node
'use strict';
// Runs on the collector machine after a successful pass (ops/fare-map/ec2/globevoy-fare-map.service,
// only with FARE_MAP_OPPORTUNITY_BUILD=on in fare-map.env). Reads DynamoDB read-only, writes S3.
//   node ops/opportunities/run-after-collector.cjs               build if the collector pass is newer
//   node ops/opportunities/run-after-collector.cjs --plan        estimate the expansion, no AWS call
//   node ops/opportunities/run-after-collector.cjs --force       rebuild even if current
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
  const prefix = String(process.env.FARE_MAP_OPPORTUNITY_PREFIX || 'opportunities');
  const backend = S.s3Backend({ bucket });
  const popularity = process.env.OPPORTUNITY_POPULARITY_FILE ? JSON.parse(fs.readFileSync(process.env.OPPORTUNITY_POPULARITY_FILE, 'utf8')) : {};
  const result = await runBuild({ dynamo: new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-2' }), backend, catalogues: S.catalogueStore(backend, { prefix }), prefix, popularity, force: has('--force'),
    log: m => console.log(JSON.stringify({ component: 'opportunity-builder', event: 'progress', message: m })) });
  console.log(JSON.stringify({ component: 'opportunity-builder', event: result.built ? 'finished' : 'skipped', ...result }));
})().catch(e => { console.error(JSON.stringify({ component: 'opportunity-builder', event: 'crashed', message: e.message })); process.exitCode = 1; });
