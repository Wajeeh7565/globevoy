'use strict';
// Operational usage log for SerpApi (GV-PROVIDER-SPEND-GUARD). Same rules as ignav-usage: only operational
// fields, never request inputs, API keys or provider payloads. Off unless SERPAPI_USAGE_LOG=on.
const counters = { 'explore-sent': 'exploreRequests', 'deals-sent': 'dealsRequests', 'cache-hit': 'cacheHits',
  'failed': 'failedRequests', 'timeout': 'timeouts', 'blocked': 'quotaBlocked' };

function record(options, event, details = {}) {
  const field = counters[event];
  if (field && options.usage) options.usage[field] = (options.usage[field] || 0) + 1;
  const env = options.env || process.env;
  if (env.SERPAPI_USAGE_LOG !== 'on' && !options.logSerpapiUsage) return;
  const row = { event: 'serpapi-usage', action: event };
  for (const key of ['endpoint', 'audience', 'outcome', 'window', 'purpose']) {
    const value = details[key];
    if (typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value)) row[key] = value;
  }
  for (const key of ['latencyMs', 'status', 'results', 'used', 'allowance', 'threshold', ...Object.values(counters)]) {
    const value = details[key];
    if (Number.isFinite(value) && value >= 0) row[key] = value;
  }
  try { (options.logSerpapiUsage || (entry => console.info(JSON.stringify(entry))))(row); } catch (_) { /* best effort */ }
}

module.exports = { record };
