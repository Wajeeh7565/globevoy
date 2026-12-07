'use strict';

const { readFileSync } = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const { identityAudit } = require('./v52-pipeline.cjs');

function compare(baseline, candidate) {
  const issues = [], changes = [];
  const push = (code, reason, detail = null) => issues.push({ market: code, reason, detail });
  const identities = new Set(), markets = new Map();
  for (const row of candidate) {
    if (!row.cityId || identities.has(row.cityId)) push(row.market, 'invalid-or-duplicate-stable-city-id');
    if (!/^[A-Z]{3}$/.test(row.market) || markets.has(row.market)) push(row.market, 'invalid-or-duplicate-market-code');
    identities.add(row.cityId);
    markets.set(row.market, row);
    const { latitude, longitude, timeZone } = row.geography ?? {};
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
      push(row.market, 'invalid-coordinates');
    }
    if (!timeZone) push(row.market, 'missing-iana-time-zone');
    else {
      try { new Intl.DateTimeFormat('en', { timeZone }); }
      catch { push(row.market, 'invalid-iana-time-zone', timeZone); }
    }
    if (!row.identity?.registryIncludesRequestAirport || !row.identity?.requestAirportMatches) {
      push(row.market, 'airport-does-not-match-validated-request-identity');
    }
    if (row.accommodation?.qualifiedProperties != null &&
      (!Number.isInteger(row.accommodation.qualifiedProperties) || row.accommodation.qualifiedProperties < 0)) {
      push(row.market, 'invalid-qualified-accommodation-count');
    }
  }
  const baselineMarkets = new Set(baseline.map(row => row.market));
  for (const row of baseline) {
    const next = markets.get(row.market);
    if (!next) {
      push(row.market, 'eligible-market-removed');
      continue;
    }
    if (row.cityId !== next.cityId) push(row.market, 'stable-city-id-changed', [row.cityId, next.cityId]);
    if (row.registryEligible !== next.registryEligible) push(row.market, 'eligibility-changed');
    const shared = next.identity?.sharedRegistryAirportOwners ?? [];
    const assigned = row.identity.sharedRegistryAirportOwners ?? [];
    if (shared.some(x => !assigned.includes(x))) push(row.market, 'new-shared-physical-airport-ownership', shared);
    const keys = ['identity', 'geography', 'accommodation', 'relevance'];
    const fields = keys.filter(k => !isDeepStrictEqual(row[k], next[k]));
    if (fields.length) changes.push({ market: row.market, fields });
  }
  for (const row of candidate) if (!baselineMarkets.has(row.market)) push(row.market, 'eligible-market-added');
  return { baseline: baseline.length, candidate: candidate.length, issues, changes, reviewRequired: issues.length > 0 || changes.length > 0 };
}

if (require.main === module) {
  const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  const [baseline, handoff] = process.argv.slice(2);
  if (!handoff) throw Error('Usage: v52-dataset-check.cjs <accepted pipeline report> <eligible market handoff>');
  const summary = compare(read(baseline).rows, identityAudit(read(handoff)));
  console.log(JSON.stringify(summary, null, 2));
  if (summary.reviewRequired) process.exitCode = 1;
}

module.exports = { compare };
