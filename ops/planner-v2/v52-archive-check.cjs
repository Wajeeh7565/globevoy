'use strict';

const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { calendarCohort, discovery, cases } = require('./v52-pipeline.cjs');
const { loadCohort } = require('./v50-offline.cjs');
const { runV2 } = require('../../backend/services/domain/planner-v2/v2-optimizer');

function output(result) {
  const tours = ts => ts.map(t => [t.cities, t.start, t.end, t.key, t.planningUsd, t.pWithinLimit]);
  return { ranked: tours(result.ranked), shortlist: tours(result.order), verification: result.verification,
    shape: result.shapes, reads: result.reads, fareBook: result.fareBook, limitUsd: result.limitUsd, feasibility: result.feasibility };
}

async function main() {
  const [main, matrix, cutoff, ...history] = process.argv.slice(2);
  assert.ok(cutoff, 'Usage: v52-archive-check.cjs <main checkout> <post-collection matrix> <cutoff> [independent fare snapshots...]');
  globalThis.fetch = () => { throw new Error('Offline only'); };
  const incumbent = require(resolve(main, 'backend/services/domain/planner-v2/v2-optimizer')).runV2;
  const sources = [calendarCohort(matrix, Date.parse(cutoff)), ...history.map(loadCohort)];
  const env = { PLANNER_V2: 'on', PLANNER_V2_HOTEL_PREFETCH: 'on', PLANNER_V2_DEADLINE_MS: '4000',
    PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35', FARE_MAP_METRO_FARE_IDENTITY: 'v2',
    FARE_MAP_AGODA_CITY_KEYS: 'on', ROUTE_AIRPORT_CORRECTIONS: 'on' };
  const comparisons = [];
  for (const source of sources) for (const { interests, regions, minCountries, ...brief } of cases) {
    const { budget } = brief;
    const query = { origin: 'Toronto (YYZ)', currency: 'CAD', themes: interests.join(','), ...brief };
    const options = { now: source.cutoff, env, readRoutes: (o, m) => source.monthly?.get(o + '|' + m) ?? [],
      ...(source.dated?.size ? { readDatePass: (o, m) => source.dated.get(o + '|' + m) ?? [] } : {}),
      ...(source.matrix ? { discoveryRows: discovery(source, query) } : {}) };
    const baseline = await incumbent(query, options);
    const off = await runV2(query, { ...options, plannerV2Team: 'offline-team', env: { ...env,
      PLANNER_V2_BALANCED_ARCHIVE_TEAM: 'off', PLANNER_V2_BALANCED_ARCHIVE_SHADOW: 'off' } });
    const guest = await runV2(query, { ...options, env: { ...env,
      PLANNER_V2_BALANCED_ARCHIVE_TEAM: 'on', PLANNER_V2_BALANCED_ARCHIVE_SHADOW: 'on' } });
    const shadow = await runV2(query, { ...options, plannerV2Team: 'offline-team', env: { ...env,
      PLANNER_V2_BALANCED_ARCHIVE_TEAM: 'off', PLANNER_V2_BALANCED_ARCHIVE_SHADOW: 'on' } });
    const team = await runV2(query, { ...options, plannerV2Team: 'offline-team', env: { ...env,
      PLANNER_V2_BALANCED_ARCHIVE_TEAM: 'on', PLANNER_V2_BALANCED_ARCHIVE_SHADOW: 'off' } });
    assert.ok([baseline, off, guest, shadow, team].every(r => r.ok));
    assert.deepEqual(output(off), output(baseline));
    assert.deepEqual(output(guest), output(off));
    assert.deepEqual(output(shadow), output(off));
    assert.equal(guest.archive, undefined);
    assert.ok(shadow.archive && !shadow.archive.selected);
    assert.ok(team.verification.sends <= off.verification.sends);
    const chosenStrict = team.order.filter(t => t.planningUsd <= team.limitUsd && t.pWithinLimit >= 0.8);
    // V49 can explore fallback tiers in ordinary serving. A passing archive arm may preserve
    // incumbent fallbacks, so record strict eligibility independently of matched behavior.
    const offStrict = off.order.filter(t => t.planningUsd <= off.limitUsd && t.pWithinLimit >= 0.8);
    assert.ok(team.order.length - chosenStrict.length <= off.order.length - offStrict.length);
    if (!team.archive.selected) assert.deepEqual(output(team), output(off));
    comparisons.push({ cohort: new Date(source.cutoff).toISOString(), sha256: source.sha256, budget,
      brief, disabledMatchesMain: true, guestMatchesDisabled: true, shadowMatchesDisabled: true,
      offSends: off.verification.sends, offChecks: off.order.length, teamSends: team.verification.sends, teamChecks: team.order.length,
      strictProtectedChecks: chosenStrict.length, incumbentNonStrictFallbackChecks: off.order.length - offStrict.length,
      team: team.archive, shadow: shadow.archive, providerRequests: 0 });
  }
  console.log(JSON.stringify({ status: 'local-equivalence-passed', comparisons }, null, 2));
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
