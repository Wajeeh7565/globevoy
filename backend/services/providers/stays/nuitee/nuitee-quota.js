'use strict';

const { createProviderQuota } = require('../../shared/provider-quota');

const quota = createProviderQuota({
  provider: 'nuitee', label: 'Nuitée', envPrefix: 'NUITEE_QUOTA_', tableEnv: 'NUITEE_CONTROL_TABLE',
  counterPrefix: 'NUITEE#', stopPrefix: 'NUITEESTOP#',
  endpoints: { post: { unitsEnv: 'POST_UNITS', limitKey: 'post' } },
  purposes: ['live', 'trip-bank'], purposeOf: (_endpoint, options) => options.quotaPurpose === 'trip-bank' ? 'trip-bank' : 'live',
  record: (_options, event, fields) => console.info(JSON.stringify({ component: 'nuitee-quota', event, ...fields }))
});

module.exports = { reserve: options => quota.reserve('post', options), usage: quota.usage, config: quota.config };
