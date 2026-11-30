#!/usr/bin/env node
'use strict';
// GV-AVAILABILITY-001: complete, time-sorted export of the analytics Searches table. The console's
// "Export to CSV" writes one unsorted scan page (50 rows), which hid searches that were stored.
// Read-only: paginated Scan with a projection; no writes. Output under .cache/ by default.
//   node ops/analytics/export-searches.cjs [--since 2026-11-30T00:00:00Z] [--table globevoy-analytics-searches] [--out .cache/analytics/searches.csv]
const fs = require('node:fs'), path = require('node:path');
const { DynamoDBClient, ScanCommand } = require('@aws-sdk/client-dynamodb');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const table = arg('--table', 'globevoy-analytics-searches'), since = arg('--since', ''), out = path.resolve(arg('--out', '.cache/analytics/searches.csv'));
const plain = a => a == null ? null : 'S' in a ? a.S : 'N' in a ? Number(a.N) : 'BOOL' in a ? a.BOOL : 'NULL' in a ? null : 'L' in a ? a.L.map(plain) : 'M' in a ? Object.fromEntries(Object.entries(a.M).map(([k, v]) => [k, plain(v)])) : 'SS' in a ? a.SS : null;
const COLUMNS = ['createdAt', 'searchId', 'parentSearchId', 'algorithmVersion', 'originCode', 'budgetBand', 'currency', 'travellers', 'tripsShown', 'refreshes', 'latencyMs',
  'outcome', 'shuffle', 'fallbackTiersShown', 'tierCandidates', 'catalogueUsed', 'catalogueReason', 'candidates', 'checks', 'ignavDispatches', 'stopReason', 'verificationMs', 'liveCheckFailures', 'clientOutcomes'];
const csv = v => { const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
(async () => {
  const db = new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-2', maxAttempts: 3 });
  const rows = []; let start, pages = 0;
  do {
    const r = await db.send(new ScanCommand({ TableName: table, ExclusiveStartKey: start,
      ProjectionExpression: 'createdAt, searchId, parentSearchId, algorithmVersion, originCode, budgetBand, currency, travellers, tripsShown, refreshes, latencyMs, searchOutcome, liveCheckFailures, events' }));
    pages++; for (const it of r.Items || []) rows.push(Object.fromEntries(Object.entries(it).map(([k, v]) => [k, plain(v)])));
    start = r.LastEvaluatedKey;
  } while (start);
  const list = rows.filter(r => !since || String(r.createdAt || '') >= since).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const lines = [COLUMNS.join(',')].concat(list.map(r => { const so = r.searchOutcome || {};
    const client = (r.events || []).filter(e => e?.type === 'search_outcome').map(e => e.outcome);
    return [r.createdAt, r.searchId, r.parentSearchId, r.algorithmVersion, r.originCode, r.budgetBand, r.currency, r.travellers, r.tripsShown, r.refreshes, r.latencyMs,
      so.outcome ?? (Number(r.tripsShown) > 0 ? 'verified' : 'empty'), so.shuffle, so.fallbackTiers?.shown, so.fallbackTiers?.candidates, so.catalogue?.used, so.catalogue?.reason,
      so.candidates, so.checks, so.dispatches?.ignav, so.stopReason, so.verificationMs, r.liveCheckFailures, client.length ? client : null].map(csv).join(','); }));
  fs.writeFileSync(out, lines.join('\n') + '\n');
  console.log(JSON.stringify({ table, scanPages: pages, rows: rows.length, exported: list.length, empty: list.filter(r => !(Number(r.tripsShown) > 0)).length, out }));
})().catch(e => { console.error(JSON.stringify({ error: e.name || 'error', message: String(e.message || '').slice(0, 200) })); process.exitCode = 1; });
