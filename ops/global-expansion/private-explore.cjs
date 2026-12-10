'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const { explorePilot } = require('./provider-validation.cjs');
const { createSerpApiClient } = require('../../backend/services/providers/flights/serpapi/serpapi-client');
const { normalizeExplore } = require('../../backend/services/providers/flights/serpapi/serpapi-explore');
const { catalogue } = require('../../backend/services/domain/planner-v2/city-catalogue');
const { admittedSerpEstimates } = require('./serp-admission.cjs');
const { _internal: disk } = require('../schedules/collect-schedules.cjs');

const rootPath = path.resolve(__dirname, '../../.cache/gv-private-explore');
const FARE_BUDGET = 2200 * 0.9 * 0.6;
const CAP = 9;
const hash = value => createHash('sha256').update(value).digest('hex');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const identity = (...fields) => fields.join('|');

async function accountSnapshot(apiKey, fetch) {
  const response = await fetch('https://serpapi.com/account.json?' + new URLSearchParams({ api_key: apiKey }), {
    redirect: 'error', signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error('SerpApi Account API HTTP ' + response.status);
  const a = await response.json();
  if (a.error || typeof a.account_id !== 'string') throw new Error('SerpApi account identity unavailable');
  return { fingerprint: hash(a.account_id), plan: a.plan_name, priceUsd: a.plan_monthly_price,
    remaining: a.total_searches_left, used: a.this_month_usage, perHour: a.account_rate_limit_per_hour,
    lastHour: a.this_hour_searches ?? a.last_hour_searches };
}

function exactMarkets() {
  const result = new Map();
  for (const city of catalogue({ exclude: ['YYZ', 'YTO'] })) {
    const record = city.row.unifiedRegistry;
    if (!record.destination?.eligible || record.destination.requiresGatewayTransfer) continue;
    for (const airport of new Set(record.origin?.airportCodes || [])) {
      result.set(airport, result.has(airport) ? null : { destinationEligible: true, cityId: city.cityId, market: city.code });
    }
  }
  return result;
}

function duplicateStatus(row, market, baseline) {
  if (!baseline) return null;
  return baseline.has(identity(market.market, row.departureDate)) || baseline.has(identity(row.arrivalAirport, row.departureDate));
}

async function execute({ apiKey, month, root = rootPath, baseline = null, fetch = globalThis.fetch,
  now = Date.now, markets = exactMarkets(), clock = () => performance.now(), reconciliation = null }) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('SerpApi credential unavailable');
  const jobs = explorePilot({ departureMonth: month, now: now() }).tasks;
  const release = disk.acquireLock(path.join(root, 'explore.lock'));
  try {
    const file = path.join(root, 'ledger.json');
    const before = await accountSnapshot(apiKey, fetch);
    const state = fs.existsSync(file) ? json(file) : { month, fingerprint: before.fingerprint, entries: {} };
    if (state.month !== month || state.fingerprint !== before.fingerprint) throw new Error('Explore ledger belongs to a different campaign or account');
    const sentBefore = Object.keys(state.entries).length;
    const unsettled = Object.values(state.entries).filter(entry => entry.status === 'reserved');
    if (unsettled.length) {
      const reportJobs = new Map(reconciliation?.entries?.map(entry => [entry.job, entry]));
      const reconciles = reconciliation?.campaign === 'gv-global-expansion-02-explore' &&
        reconciliation.month === month && reconciliation.aborted === 'unsettled-provider-response' &&
        reconciliation.reservedSends === sentBefore && reconciliation.observedAccountConsumption >= unsettled.length &&
        reconciliation.accountAfter?.searchesRemaining === before.remaining && [...Object.entries(state.entries)].every(([id, row]) =>
          reportJobs.get(id)?.at === row.at && reportJobs.get(id)?.status === row.status);
      if (!reconciles) throw new Error('Unsettled Explore reservation requires reconciliation');
      for (const entry of unsettled) {
        entry.status = 'terminal';
        entry.reason = 'response-unavailable-counted';
        entry.reconciledAt = new Date(now()).toISOString();
      }
      disk.writeAtomic(file, JSON.stringify(state));
    }

    const pending = CAP - sentBefore;
    if (pending < 0 || before.plan !== 'Free Plan' || before.priceUsd !== 0 ||
        ![before.remaining, before.perHour, before.lastHour, before.used].every(Number.isSafeInteger) ||
        before.remaining < pending || before.perHour - before.lastHour < pending) {
      throw new Error('Existing free account allowance is insufficient or unverified');
    }
    const save = () => disk.writeAtomic(file, JSON.stringify(state));
    const unique = new Map();
    let aborted;
    const env = { SERPAPI_EXPLORE: 'on', SERPAPI_TIMEOUT_MS: '10000', SERPAPI_QUOTA_ACCOUNT: 'gv-global-expansion-02-explore' };
    let activeJob;
    const client = createSerpApiClient({ fetch, clock, getKey: () => apiKey, reserve(endpoint) {
      if (endpoint !== 'explore' || !activeJob || state.entries[activeJob] || Object.keys(state.entries).length >= CAP) {
        return { ok: false, reason: 'private-explore-campaign-cap' };
      }
      state.entries[activeJob] = { status: 'reserved', at: new Date(now()).toISOString() };
      save();
      return { ok: true };
    } });
    for (const job of jobs) {
      const id = identity(job.region, job.nights);
      if (state.entries[id]) continue;
      activeJob = id;
      const result = await client.search(job.engine, { ...job.params, month: Number(month.slice(5)) }, { env });
      if (['serpapi-timeout', 'serpapi-network', 'serpapi-quota-unavailable'].includes(result.reason)) {
        aborted = 'unsettled-provider-response';
        break;
      }
      if (result.reason === 'serpapi-circuit-open') { aborted = 'provider-circuit-open'; break; }
      if (!state.entries[id]) throw new Error('Explore send was not durably reserved');
      const normalized = result.ok ? normalizeExplore(result.body, { origin: job.origin, env }).rows : [];
      const matchedMonth = normalized.filter(row => row.departureDate.startsWith(month + '-'));
      const eligible = admittedSerpEstimates({ rows: matchedMonth, origin: job.origin, exactMarketByAirport: markets });
      const overlaps = eligible.filter(row => duplicateStatus(row, markets.get(row.arrivalAirport), baseline));
      for (const row of eligible) {
        const key = identity(row.arrivalAirport, row.departureDate, row.returnDate);
        const prior = unique.get(key) || { cityId: row.cityId, overlap: duplicateStatus(row, markets.get(row.arrivalAirport), baseline) };
        unique.set(key, { ...prior, underFlightBudget: prior.underFlightBudget || row.priceUsd <= FARE_BUDGET,
          withinPlannerUpperBound: prior.withinPlannerUpperBound || result.ms <= 2500 });
      }
      state.entries[id] = { ...state.entries[id], status: result.ok ? 'ok' : 'terminal',
        httpStatus: result.status || null, reason: result.reason || null,
        latencyMs: Number.isFinite(result.ms) ? Math.round(result.ms) : null,
        pricedRows: normalized.length, monthMatched: matchedMonth.length, eligible: eligible.length,
        exactCachedOutboundOverlap: baseline ? overlaps.length : null };
      save();
      if ([401, 403, 429].includes(result.status)) { aborted = 'provider-refused'; break; }
    }
    const after = await accountSnapshot(apiKey, fetch).catch(() => null);
    const entries = Object.entries(state.entries).map(([job, data]) => ({ job, ...data }));
    const rows = [...unique.values()];
    const completeCohort = sentBefore === 0 && entries.length === CAP && !aborted;
    return {
      campaign: 'gv-global-expansion-02-explore', traffic: 'private-local-operator', month, cappedSends: CAP,
      reservedSends: entries.length, successfulResponses: entries.filter(row => row.status === 'ok').length, aborted: aborted || null,
      accountBefore: { plan: before.plan, searchesRemaining: before.remaining, hourlyLimit: before.perHour },
      accountAfter: after && { plan: after.plan, searchesRemaining: after.remaining, hourlyLimit: after.perHour },
      observedAccountConsumption: after ? before.remaining - after.remaining : null,
      additionalProviderUsd: after?.plan === 'Free Plan' && after.priceUsd === 0 ? 0 : null,
      completeCohort, baselineComparable: baseline !== null,
      uniqueEligibleRoundTrips: completeCohort ? rows.length : null,
      uniqueEligibleDestinations: completeCohort ? new Set(rows.map(row => row.cityId)).size : null,
      incrementalAgainstExactOutbound: completeCohort && baseline ? rows.filter(row => row.overlap === false).length : null,
      withinFlightBudget: completeCohort ? rows.filter(row => row.underFlightBudget).length : null,
      withinPlannerUpperBound: completeCohort ? rows.filter(row => row.withinPlannerUpperBound).length : null,
      observedThisRun: {
        eligibleRoundTrips: rows.length, eligibleDestinations: new Set(rows.map(row => row.cityId)).size,
        withoutExactOutboundDuplicate: baseline ? rows.filter(row => row.overlap === false).length : null,
        withinPlannerUpperBound: rows.filter(row => row.withinPlannerUpperBound).length
      },
      verifiedRecommendationLift: null, entries
    };
  } finally { release(); }
}

async function main() {
  const { values } = parseArgs({ options: { month: { type: 'string' }, baseline: { type: 'string' }, reconcile: { type: 'string' } } });
  if (process.env.GV_PRIVATE_EXPLORE_RUN !== 'on') throw new Error('Private Explore execution has not been enabled');
  const baseline = values.baseline ? new Set(json(values.baseline)) : null;
  const result = await execute({ apiKey: process.env.SERPAPI_API_KEY, month: values.month, baseline, reconciliation: values.reconcile ? json(values.reconcile) : null });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
if (require.main === module) main().catch(error => {
  process.stderr.write((error.name === 'TypeError' ? 'Provider connection failed' : error.message) + '\n');
  process.exitCode = 1;
});
module.exports = { execute };
