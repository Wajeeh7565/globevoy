'use strict';
// GV-SERPAPI-V2 activation helper (offline; sends nothing, writes nothing).
// Reads Lambda environment variables as JSON on stdin and prints the SerpApi guard's configuration status, its
// fingerprint and the stop row to write (closed: enabled=false). Values whose names look secret are never printed.
//   aws lambda get-function-configuration --function-name globevoy-recommendations --region us-east-2 \
//     --query Environment.Variables --output json | node ops/serpapi/guard-fingerprint.cjs
const { _internal } = require('../../backend/services/providers/flights/serpapi/serpapi-quota');

function check(env) {
  const cfg = _internal.config(env);
  const problems = [];
  if (env.SERPAPI_QUOTA_ENABLED !== 'on') problems.push('SERPAPI_QUOTA_ENABLED is not on (requests are refused: serpapi-quota-not-enabled)');
  if (!cfg) problems.push('SERPAPI_QUOTA_* settings are missing or malformed (requests are refused: serpapi-quota-unconfigured)');
  else {
    if (!cfg.hourly) problems.push('SERPAPI_QUOTA_HOURLY is required for SerpApi');
    if (cfg.period !== 'monthly') problems.push('SERPAPI_QUOTA_PERIOD must be monthly for SerpApi');
  }
  if (env.SERPAPI_API_KEY) problems.push('SERPAPI_API_KEY is set: the client refuses a key in the configuration; use SERPAPI_SECRET_ID');
  if (!env.SERPAPI_SECRET_ID) problems.push('SERPAPI_SECRET_ID is not set');
  if (env.SERPAPI_TEAM_SEARCH) problems.push('SERPAPI_TEAM_SEARCH must not be a setting (it is set per team search)');
  if (String(env.SERPAPI_DISCOVERY || '').toLowerCase() === 'on') problems.push('SERPAPI_DISCOVERY must stay unset globally');
  const stopRow = cfg ? { TableName: cfg.table, Item: { pk: { S: 'SERPAPISTOP#' + cfg.account }, sk: { S: 'control' }, configuration: { S: cfg.fingerprint }, enabled: { BOOL: false } } } : null;
  return { ok: problems.length === 0, problems, limits: cfg ? { account: cfg.account, period: cfg.period, start: new Date(cfg.start).toISOString(), daily: cfg.daily, hourly: cfg.hourly || null,
    billing: cfg.billing, explore: cfg.explore, deals: cfg.deals, purposeCaps: cfg.purposeCaps } : null, fingerprint: cfg?.fingerprint || null, stopRowClosed: stopRow };
}

if (require.main === module) {
  let text = '';
  process.stdin.on('data', c => { text += c; }).on('end', () => { console.log(JSON.stringify(check(JSON.parse(text || '{}')), null, 2)); });
}
module.exports = { check };
