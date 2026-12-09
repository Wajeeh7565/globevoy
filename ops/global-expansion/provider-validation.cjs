'use strict';

const { parseArgs } = require('node:util');
const { loadExpansion, validationBatch } = require('../../backend/services/domain/schedules/registry-expansion');
const { checkedManifest } = require('./schedule-plan.cjs');
const { providerPlan } = require('../../backend/services/domain/discovery/provider-plan');
const { exploreParams } = require('../../backend/services/providers/flights/serpapi/serpapi-explore');

function explorePilot({ departureMonth, budgetUsd = 2200, now = Date.now() } = {}) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(departureMonth) || departureMonth < new Date(now).toISOString().slice(0, 7)) {
    throw new Error('Choose a current or future pilot departure month');
  }
  const env = { SERPAPI_EXPLORE: 'on', SERPAPI_EXPLORE_PILOT: 'on' };
  const jobs = [];
  for (const nights of [3, 7, 12]) {
    const plan = providerPlan({ origin: 'YYZ', budgetUsd, party: { adults: 1 }, nights, flexible: true }, { env });
    for (const region of plan.explore?.regions || []) {
      jobs.push({ origin: 'YYZ', region, nights, consumerDepartureMonth: departureMonth,
        engine: 'google_travel_explore',
        params: exploreParams({ origin: 'YYZ', region, nights, maxPriceUsd: plan.explore.maxPriceUsd }) });
    }
  }
  if (jobs.length !== 9 || new Set(jobs.map(job => JSON.stringify(job.params))).size !== 9) {
    throw new Error('The Explore pilot needs nine distinct requests');
  }
  return {
    approved: false, account: 'gv-global-expansion-02-explore', sends: 9, units: 9,
    defaultAttributionUsd: 0.135, actualIncrementalUsd: null,
    metrics: ['unique-eligible-exact-itineraries', 'cached-exact-overlap', 'new-eligible-destinations',
      'within-planner-cutoff', 'quota-denial', 'returned-date-window'],
    tasks: jobs
  };
}

function run(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    origin: { type: 'string', default: 'YYZ' }, departure: { type: 'string', default: '2027-03-04' }
  }});
  if (!checkedManifest().has(values.origin)) throw new Error('Origin must be a physical airport on the manifest');
  const review = loadExpansion();
  return {
    release: 'gv-registry-expansion-02-v1', approved: false, canonicalIdentities: review.base.records.length,
    dormantIdentities: review.additions.length, decisions: review.adjudications,
    withheldLodgingCityIds: review.withheldLodgingCityIds,
    validation: validationBatch({ origin: values.origin, departure: values.departure }),
    explorePilot: explorePilot({ departureMonth: values.departure.slice(0, 7) })
  };
}

if (require.main === module) {
  try { process.stdout.write(JSON.stringify(run(), null, 2) + '\n'); }
  catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}

module.exports = { run, explorePilot };
