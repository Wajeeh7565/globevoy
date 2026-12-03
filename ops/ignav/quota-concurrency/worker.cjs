'use strict';
// GV-IGNAV-QUOTA-CONCURRENCY: one independent client (like one Lambda instance) for run.cjs. No Ignav request.
const [mod, table, account, daily, n, startAt] = process.argv.slice(2);
const quota = require(mod);
const env = { IGNAV_QUOTA_ENABLED: 'on', IGNAV_QUOTA_APPROVED: 'true', IGNAV_CONTROL_TABLE: table, IGNAV_QUOTA_ACCOUNT: account,
  IGNAV_QUOTA_PERIOD: 'monthly', IGNAV_QUOTA_PERIOD_START: '2026-12-01T00:00:00Z', IGNAV_QUOTA_DAILY: daily, IGNAV_QUOTA_BILLING: '10000',
  IGNAV_QUOTA_FARE_UNITS: '1', IGNAV_QUOTA_LINK_UNITS: '1', IGNAV_QUOTA_WARN_PERCENT: '50,80,95' };
(async () => {
  let retries = 0;
  const wait = Number(startAt) - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait));
  const results = await Promise.all(Array.from({ length: Number(n) }, async () => {
    const t = Date.now(); const r = await quota.reserve('fare', { env, quotaConflictRetry: () => retries++, logIgnavUsage: () => {} });
    return { ok: r.ok, reason: r.reason || 'ok', ms: Date.now() - t };
  }));
  console.log(JSON.stringify({ retries, results }));
})().catch(e => { console.log(JSON.stringify({ error: e.name + ': ' + e.message })); });
