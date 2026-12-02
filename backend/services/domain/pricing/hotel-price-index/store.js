'use strict';
// No environment or caller option may reopen storage during containment.
const DEFAULT_RETENTION_DAYS = 35;
const storageOn = () => false;
const planningOn = () => false;
const cityKey = cityId => String(cityId).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 120);
const key = cityId => ({ pk: { S: 'PI#city' }, sk: { S: cityKey(cityId) } });
function retentionDays(env = process.env) {
  const days = Number(String(env.PRICE_INDEX_RETENTION_DAYS ?? '').trim());
  return Number.isFinite(days) && days >= 1 ? Math.min(365, Math.floor(days)) : DEFAULT_RETENTION_DAYS;
}
const write = async () => ({ stored: false, reason: 'storage-off' });
const read = async () => null;
const loadAll = async () => new Map();
module.exports = { write, read, loadAll, storageOn, planningOn, retentionDays, DEFAULT_RETENTION_DAYS, _internal: { key, reset() {} } };
