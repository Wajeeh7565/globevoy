'use strict';
// GV-IGNAV-QUOTA-CONCURRENCY: concurrent-reservation check against a real ledger table. No Ignav request.
// Starts <processes> independent clients that each make <perProcess> reservations at the same instant, then
// reads the counters. Seeds the stop row for <account> with the matching fingerprint. Use an isolated table
// or a dedicated test account; on the production account every reservation uses one real quota unit.
// Needs AWS credentials in the environment and @aws-sdk/client-dynamodb resolvable (e.g. NODE_PATH).
//   node ops/ignav/quota-concurrency/run.cjs <absolute path to ignav-quota.js> <table> <account> <daily> <processes> <perProcess>
const { spawn } = require('child_process'); const path = require('path');
const [mod, table, account, daily, P, n] = process.argv.slice(2);
const quota = require(mod);
const { DynamoDBClient, PutItemCommand, GetItemCommand } = require('@aws-sdk/client-dynamodb');
const db = new DynamoDBClient({ region: 'us-east-2' });
const env = { IGNAV_QUOTA_APPROVED: 'true', IGNAV_CONTROL_TABLE: table, IGNAV_QUOTA_ACCOUNT: account, IGNAV_QUOTA_PERIOD: 'monthly',
  IGNAV_QUOTA_PERIOD_START: '2026-12-01T00:00:00Z', IGNAV_QUOTA_DAILY: daily, IGNAV_QUOTA_BILLING: '10000', IGNAV_QUOTA_FARE_UNITS: '1',
  IGNAV_QUOTA_LINK_UNITS: '1', IGNAV_QUOTA_WARN_PERCENT: '50,80,95' };
const pct = (a, p) => a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(p * a.length) - 1)] : null;
(async () => {
  const fp = quota._internal.config(env).fingerprint;
  await db.send(new PutItemCommand({ TableName: table, Item: { pk: { S: 'IGNAVSTOP#' + account }, sk: { S: 'control' }, enabled: { BOOL: true }, configuration: { S: fp } } }));
  const startAt = Date.now() + 4000;
  const outs = await Promise.all(Array.from({ length: Number(P) }, () => new Promise(res => {
    const c = spawn(process.execPath, [path.join(__dirname, 'worker.cjs'), mod, table, account, daily, n, String(startAt)], { env: process.env });
    let o = ''; c.stdout.on('data', d => o += d); c.stderr.on('data', d => o += d); c.on('close', () => res(o.trim()));
  })));
  const all = [], errs = []; let retries = 0;
  for (const o of outs) { try { const j = JSON.parse(o.split('\n').pop()); if (j.error) errs.push(j.error); else { retries += j.retries; all.push(...j.results); } } catch { errs.push(o.slice(0, 200)); } }
  const day = new Date(); day.setUTCHours(0, 0, 0, 0);
  const get = async sk => Number((await db.send(new GetItemCommand({ TableName: table, Key: { pk: { S: 'IGNAV#' + account }, sk: { S: sk } }, ConsistentRead: true }))).Item?.used?.N || 0);
  const reasons = {}; for (const r of all) reasons[r.reason] = (reasons[r.reason] || 0) + 1;
  const ms = all.map(r => r.ms);
  console.log(JSON.stringify({ code: path.basename(mod), processes: Number(P), perProcess: Number(n), daily: Number(daily), attempted: all.length,
    outcomes: reasons, conflictRetries: retries, dailyCounter: await get('daily#' + day.toISOString()), billingCounter: await get('billing#2026-12-01T00:00:00.000Z'),
    latencyMs: { p50: pct(ms, 0.5), p95: pct(ms, 0.95), max: Math.max(...ms) }, errors: errs }));
})().catch(e => { console.error(e); process.exit(1); });
