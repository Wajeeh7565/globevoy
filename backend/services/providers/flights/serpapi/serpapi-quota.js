'use strict';
// SerpApi spending guard (GV-PROVIDER-SPEND-GUARD): the SerpApi spec for providers/shared/provider-quota.js.
// Settings SERPAPI_QUOTA_* (same meaning as IGNAV_QUOTA_*), ledger table SERPAPI_CONTROL_TABLE (may be the
// Ignav control table: rows are prefixed SERPAPI# and SERPAPISTOP#, so they never collide).
// One SerpApi search = one unit by default (SERPAPI_QUOTA_EXPLORE_UNITS, SERPAPI_QUOTA_DEALS_UNITS).
// Purposes: discovery (search-time Explore/Deals), surprise (Surprise Me), prefetch (scheduled warm-up).
// Fail-closed (GV-SERPAPI-V2): every SerpApi request is refused unless SERPAPI_QUOTA_ENABLED=on and the guard is fully
// configured with daily, hourly (SERPAPI_QUOTA_HOURLY) and monthly billing limits (SERPAPI_QUOTA_PERIOD=monthly) and
// its stop row. SERPAPI_QUOTA_KILL=on refuses everything at once. Ignav's guard is unchanged.
const { record } = require('./serpapi-usage');
const { createProviderQuota } = require('../../shared/provider-quota');

const SERPAPI_SPEC = {
  provider: 'serpapi', label: 'SerpApi', envPrefix: 'SERPAPI_QUOTA_', tableEnv: 'SERPAPI_CONTROL_TABLE',
  counterPrefix: 'SERPAPI#', stopPrefix: 'SERPAPISTOP#', logEnv: 'SERPAPI_USAGE_LOG', record,
  endpoints: { explore: { unitsEnv: 'EXPLORE_UNITS', limitKey: 'explore' }, deals: { unitsEnv: 'DEALS_UNITS', limitKey: 'deals' } },
  purposes: ['discovery', 'surprise', 'prefetch'],
  purposeOf: (endpoint, options) => ['surprise', 'prefetch'].includes(options.quotaPurpose) ? options.quotaPurpose : 'discovery',
  // Estimate for attribution only (about USD 0.015 a search on the Developer plan); override with
  // SERPAPI_QUOTA_UNIT_MICRO_USD. Not a billing figure.
  defaultUnitMicroUsd: 15000,
  failClosed: { hourly: true, period: 'monthly' }
};

const guard = createProviderQuota(SERPAPI_SPEC);
module.exports = { reserve: guard.reserve, SERPAPI_SPEC,
  _internal: { config: guard.config, billingWindow: guard.billingWindow, ...guard._internal } };
