'use strict';
// GV-REC-V2-V45: the controlled-validation report reads existing CloudWatch events only (synthetic events here).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vr = require('../../ops/planner-v2/validation-report.cjs');

const REQ = '11111111-2222-3333-4444-555555555555';
const line = o => ({ timestamp: 1000, message: `2026-12-05T15:00:00.000Z\t${REQ}\tINFO\t${JSON.stringify(o)}` });
const dump = { events: [
  line({ component: 'planner-v2', mode: 'on', team: 'hash-not-printed', ms: 1800, ranked: 12, toVerify: 6, verification: { model: 'prefetch', sends: 20 },
    fareBook: { calendar: 2262, cached: 6979, serpapi: 0 }, shapes: { 1: { found: 335, fits: 335, cheapestUsd: 832 }, 2: { found: 210, fits: 210, cheapestUsd: 1337 } },
    planned: [{ route: 'LIS>MAD', pWithinLimit: 0.9, planningUsd: 1534.2, rankingScore: 1.2961 }, { route: 'BNA', pWithinLimit: 0.88, planningUsd: 1513, rankingScore: 1.109 }] }),
  line({ component: 'planner-v2-live', v2Slots: 2,
    verified: [{ route: 'lisbon-pt>madrid-es', engine: 'planner-v2', v2Rank: 1, outcome: 'ok', liveTotalMinor: 190400 }, { route: 'nashville-us', engine: 'planner-v2', v2Rank: 2, outcome: 'stopped-live-check-time-limit', liveTotalMinor: null }],
    displayed: [{ route: 'lisbon-pt>madrid-es', role: 'best-balance', engine: 'planner-v2', liveUsd: 1400 }] }),
  line({ event: 'gv-verification-invocation', algorithmVersion: 'main-test', latencyMs: 24000, inputs: { tripBudgetBand: '2000_3000' },
    verification: { maxSends: 20, elapsedMs: 22000, stopReason: 'verification-deadline',
      usage: { ignav: { sends: 5, http200: 5, timedOut: 0, cancelled: 0, cache: { shared: 0 } }, nuitee: { sends: 3, http200: 2, timedOut: 0, cancelled: 1 } },
      attempts: [
        { attempt: 1, cities: ['lisbon-pt', 'madrid-es'], planned: { flightsUsd: 700, hotelsUsd: 800, totalUsd: 1500 }, reason: 'ok', stage: 'verified', timing: { startedMs: 2, elapsedMs: 12000 },
          live: { confirmedFlightMinor: 95200 }, sends: { ignav: 3, nuitee: 2 },
          providerRequests: [{ provider: 'nuitee', status: 200, outcome: 'response', startedMs: 100, latencyMs: 9000 }, { provider: 'nuitee', status: 200, outcome: 'response', startedMs: 101, latencyMs: 7000 },
            { provider: 'ignav', status: 200, outcome: 'response', startedMs: 150, latencyMs: 3100 }] },
        { attempt: 2, cities: ['nashville-us'], planned: { flightsUsd: 600, hotelsUsd: 500, totalUsd: 1100 }, reason: 'stopped-live-check-time-limit', stage: 'verification', timing: { startedMs: 2, elapsedMs: 22000 },
          providerRequests: [{ provider: 'nuitee', status: null, outcome: 'deadline-cancelled', startedMs: 90, latencyMs: 21900 }, { provider: 'ignav', status: 200, outcome: 'response', startedMs: 120, latencyMs: 3300 }] }] } }),
  { timestamp: 1001, message: `REPORT RequestId: ${REQ}\tDuration: 24100.50 ms\tBilled Duration: 24101 ms` }
] };

test('validation report: shapes, order, slots, prices, outcomes, latency and provider use per search', () => {
  const [r] = vr.report(dump, { budgets: [2500] });
  assert.equal(r.candidates.generated, 545); assert.equal(r.candidates.feasible, 545);
  assert.equal(r.verification.model, 'prefetch'); assert.equal(r.verification.multiCityInSlots, 1);
  assert.deepEqual(r.verification.order.map(o => o.cities), [2, 1]);
  assert.equal(r.calendar.cells, 2262);
  assert.equal(r.cadPerUsd, 1.36);
  const [a, b] = r.checks;
  assert.deepEqual([a.live.flightsUsd, a.live.hotelsUsd, a.live.totalUsd], [700, 700, 1400]);
  assert.equal(a.flightRatio, 1); assert.equal(a.hotelRatio, 0.88);
  assert.equal(b.reason, 'stopped-live-check-time-limit'); assert.equal(r.timeLimit, 1);
  assert.equal(r.passRate, 0.5);
  assert.deepEqual(r.budgetUse, [{ route: 'lisbon-pt>madrid-es', share: 0.76 }]);
  assert.equal(r.latency.lambdaMs, 24101); assert.equal(r.latency.nuitee.medianMs, 8000); assert.equal(r.latency.nuitee.cancelled, 1);
  assert.equal(r.providers.ignav.estimatedUsd, 0.01);
  const md = vr.markdown([r], [r]);
  assert.ok(md.includes('Judgement inputs for the 0.9 factor'));
  assert.ok(!/hash-not-printed/.test(JSON.stringify(r) + md), 'no team identifier in the report');
});
