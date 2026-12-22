#!/usr/bin/env node
// GV-REC-RELIABILITY-006: add the collector's stored daily fares (D# rows) for every city in an existing replay snapshot,
// so the replay sees the between-city dates the planner can read with FARE_MAP_LEG_DATES. Read-only: one DynamoDB Query per
// city and month, capped by --max-rcu and paced by --rcu-per-sec. No writes to AWS, no provider calls.
//   $env:AWS_REGION="us-east-2"; $env:FARE_MAP_TABLE="globevoy-fare-map"
//   node ops/fare-map/add-onward-dates.mjs --in <snapshot.json.gz> --out <snapshot-dates.json.gz> --cli-credentials
import { createRequire } from 'node:module'; import fs from 'node:fs'; import zlib from 'node:zlib'; import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url), D = '../../backend/services/domain/fare-map/';
const I = require(D + 'fare-map-optimizer.js')._internal, dates = require(D + 'fare-map-dates.js');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const argv = process.argv.slice(2), arg = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const MAX_RCU = Number(arg('--max-rcu', 15000)), RATE = Number(arg('--rcu-per-sec', 150)), env = { FARE_MAP_TABLE: process.env.FARE_MAP_TABLE };
if (!env.FARE_MAP_TABLE || !arg('--in') || !arg('--out')) { console.error('Set FARE_MAP_TABLE and pass --in and --out.'); process.exit(2); }
const body = JSON.parse(zlib.gunzipSync(fs.readFileSync(arg('--in'))).toString('utf8'));
const credentials = argv.includes('--cli-credentials') ? async () => { const j = JSON.parse(execFileSync('aws', ['configure', 'export-credentials', '--format', 'process'], { encoding: 'utf8', shell: process.platform === 'win32' })); return { accessKeyId: j.AccessKeyId, secretAccessKey: j.SecretAccessKey, sessionToken: j.SessionToken }; } : undefined;
const client = new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-2', maxAttempts: 4, ...(credentials ? { credentials } : {}) });
let rcu = 0, calls = 0; const started = Date.now();
const db = { async send(c, o) {
  if (c?.constructor?.name !== 'QueryCommand') throw Error('read-only: ' + c?.constructor?.name + ' refused');
  if (rcu >= MAX_RCU) throw Error('read limit reached');
  c.input.ReturnConsumedCapacity = 'TOTAL'; calls++; const r = await client.send(c, o); rcu += r.ConsumedCapacity?.CapacityUnits || 0;
  const ahead = 1000 * rcu / RATE - (Date.now() - started); if (ahead > 0) await new Promise(z => setTimeout(z, ahead)); return r; } };
const known = new Set([...I.rows().map(I.code), ...I.dynamicRows(I.rows()).map(I.code), 'YTO', 'YYZ', 'YVR', 'YMQ', 'YUL'].filter(Boolean));
const keys = Object.keys(body.partitions), packed = {}, diagnostics = {}; let failed = 0, next = 0, fares = 0;
await Promise.all(Array.from({ length: 12 }, async () => { while (next < keys.length) { const k = keys[next++], [o, m] = k.split('|');
  try { const by = new Map(); for (const r of await dates.readDatePassFrom(o, m, { env, dynamo: db, limit: 400, diagnostics })) if (known.has(r.destination)) { if (!by.has(r.destination)) by.set(r.destination, []); by.get(r.destination).push(r); }
    for (const [d, list] of by) { packed[o + '>' + d + '|' + m] = { at: list[0].observedAt, d: dates.pack(list) }; fares += list.length; } }
  catch (e) { failed++; if (failed < 3) console.error(k, e.message); } } }));
fs.writeFileSync(arg('--out'), zlib.gzipSync(JSON.stringify({ ...body, packedDates: packed })));
console.log(JSON.stringify({ partitions: keys.length, failed, truncated: diagnostics.truncated || 0, routeMonths: Object.keys(packed).length, fares, calls, rcu: Math.round(rcu), seconds: Math.round((Date.now() - started) / 1000) }));
