'use strict';
// Ignav spending guard. Since GV-PROVIDER-SPEND-GUARD this is the Ignav spec for the shared engine in
// providers/shared/provider-quota.js; settings (IGNAV_QUOTA_*, IGNAV_CONTROL_TABLE), row keys (IGNAV#,
// IGNAVSTOP#), reasons (ignav-quota-*) and the configuration fingerprint are unchanged.
//
// History kept for reviewers:
//   - GV-REC-WEEK1: optional per-purpose caps, IGNAV_QUOTA_PURPOSE_CAPS="calendar:3500,booking-link:500".
//   - GV-IGNAV-QUOTA-CONCURRENCY (3 December 2026 incident): reservations for one account run one at a time
//     per instance; pure TransactionConflict cancellations are retried with jitter; queue and retries respect
//     the verification deadline. See docs/releases/GV-IGNAV-QUOTA-CONCURRENCY.md.
const { record } = require('./ignav-usage');
const { createProviderQuota } = require('../../shared/provider-quota');

const IGNAV_SPEC = {
  provider: 'ignav', label: 'Ignav', envPrefix: 'IGNAV_QUOTA_', tableEnv: 'IGNAV_CONTROL_TABLE',
  counterPrefix: 'IGNAV#', stopPrefix: 'IGNAVSTOP#', logEnv: 'IGNAV_USAGE_LOG', record,
  // Order matters for the fingerprint: fare, then link (as before).
  endpoints: { fare: { unitsEnv: 'FARE_UNITS', limitKey: 'fare' }, 'booking-link': { unitsEnv: 'LINK_UNITS', limitKey: 'link' } },
  purposes: ['live', 'calendar', 'booking-link', 'trip-bank'],
  // Fare requests are live checks unless the caller says otherwise (options.quotaPurpose = 'calendar').
  purposeOf: (endpoint, options) => endpoint === 'booking-link' ? 'booking-link' : ['calendar', 'trip-bank'].includes(options.quotaPurpose) ? options.quotaPurpose : 'live',
  defaultUnitMicroUsd: 2000
};

const guard = createProviderQuota(IGNAV_SPEC);
module.exports = { reserve: guard.reserve, usage: guard.usage, IGNAV_SPEC,
  _internal: { config: guard.config, billingWindow: guard.billingWindow, ...guard._internal } };
