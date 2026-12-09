'use strict';
// SerpApi spending guard (GV-PROVIDER-SPEND-GUARD): the SerpApi spec for providers/shared/provider-quota.js.
// Settings SERPAPI_QUOTA_* (same meaning as IGNAV_QUOTA_*), ledger table SERPAPI_CONTROL_TABLE (may be the
// Ignav control table: rows are prefixed SERPAPI# and SERPAPISTOP#, so they never collide).
// One SerpApi search = one unit by default (SERPAPI_QUOTA_EXPLORE_UNITS, SERPAPI_QUOTA_DEALS_UNITS).
// Purposes: discovery (search-time Explore/Deals), surprise (Surprise Me), prefetch (scheduled warm-up).
// Both the feature and the persistent quota must be armed before a send.
const { record } = require('./serpapi-usage');
const { createProviderQuota } = require('../../shared/provider-quota');

const PILOT_ACCOUNT = 'gv-global-expansion-02-explore';
const pilotMode = env => String(env.SERPAPI_EXPLORE_PILOT || '').trim().toLowerCase() === 'on';

const SERPAPI_SPEC = {
  provider: 'serpapi', label: 'SerpApi', envPrefix: 'SERPAPI_QUOTA_', tableEnv: 'SERPAPI_CONTROL_TABLE',
  requirePersistent: true,
  backgroundWarnings: true,
  campaign: env => env.SERPAPI_QUOTA_ACCOUNT === PILOT_ACCOUNT
    ? { key: 'campaign#gv-global-expansion-02-explore', limit: 9 }
    : null,
  counterPrefix: 'SERPAPI#', stopPrefix: 'SERPAPISTOP#', logEnv: 'SERPAPI_USAGE_LOG', record,
  endpoints: { explore: { unitsEnv: 'EXPLORE_UNITS', limitKey: 'explore' }, deals: { unitsEnv: 'DEALS_UNITS', limitKey: 'deals' } },
  purposes: ['discovery', 'surprise', 'prefetch'],
  purposeOf: (endpoint, options) => ['surprise', 'prefetch'].includes(options.quotaPurpose) ? options.quotaPurpose : 'discovery',
  // Estimate for attribution only (about USD 0.015 a search on the Developer plan); override with
  // SERPAPI_QUOTA_UNIT_MICRO_USD. Not a billing figure.
  defaultUnitMicroUsd: 15000
};

const guard = createProviderQuota(SERPAPI_SPEC);
function reserve(endpoint, options = {}) {
  const env = options.env || process.env;
  if ((pilotMode(env) || env.SERPAPI_QUOTA_ACCOUNT === PILOT_ACCOUNT) && (!pilotMode(env) || endpoint !== 'explore' ||
      Number(env.SERPAPI_QUOTA_EXPLORE_UNITS) !== 1 || env.SERPAPI_QUOTA_ACCOUNT !== PILOT_ACCOUNT)) {
    return Promise.resolve({ ok: false, reason: 'serpapi-quota-pilot-scope' });
  }
  return guard.reserve(endpoint, { ...options, env });
}

module.exports = { reserve, SERPAPI_SPEC,
  _internal: { config: guard.config, billingWindow: guard.billingWindow, ...guard._internal } };
