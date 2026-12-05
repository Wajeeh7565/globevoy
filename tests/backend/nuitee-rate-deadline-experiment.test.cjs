'use strict';
// GV-REC-V2-V49: Nuitee rate-deadline experiment. Offline: synthetic analytics events only.
const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../../ops/nuitee/rate-deadline-experiment.cjs');
const { invocation } = require('../../backend/services/analytics/verification-analytics');

// One search: `stays` = [{ outcome, hotels, offers, usable }], latency per Nuitee request, verified itineraries shown.
function search({ stays, latencyMs = 9000, shown = 1, providerTimeoutS = null, timedOut = 0 }) {
  return { message: 'INFO ' + JSON.stringify({ event: 'gv-verification-invocation', latencyMs: 20000, verification: {
    verifiedShownCount: shown, usage: { nuitee: { sends: stays.length, timedOut, http200: stays.length - timedOut } },
    attempts: [{ shown: shown > 0, stayOutcomes: stays.map(s => s.outcome), stayAvailability: stays.map(s => ({ hotels: s.hotels, offers: s.offers, usable: s.usable, providerTimeoutS })),
      providerRequests: stays.map(() => ({ provider: 'nuitee', latencyMs })) }] } }) };
}
const arm = (n, stay, opts) => Array.from({ length: n }, () => search({ stays: [stay, stay, stay], ...opts }));
const ok = { outcome: 'ok', hotels: 40, offers: 120, usable: 30 };

test('events: only verification analytics lines are read; other lines and broken JSON are ignored', () => {
  const ev = X.eventsFrom({ events: [{ message: 'START RequestId: x' }, { message: 'INFO {"event":"gv-verification-invocation",' }, search({ stays: [ok] })] });
  assert.equal(ev.length, 1);
});

test('verdict: too few searches or stays is insufficient evidence, never an acceptance', () => {
  const c = X.armMetrics(X.eventsFrom(arm(3, ok))), t = X.armMetrics(X.eventsFrom(arm(3, ok, { latencyMs: 7000 })));
  assert.equal(X.verdict(c, t).verdict, 'insufficient-evidence');
});

test('verdict: faster replies with fewer hotels are rejected (coverage before speed)', () => {
  const c = X.armMetrics(X.eventsFrom(arm(10, ok, { latencyMs: 10500 })));
  const t = X.armMetrics(X.eventsFrom(arm(10, { ...ok, hotels: 30, usable: 22 }, { latencyMs: 7000, providerTimeoutS: 8 })));
  const d = X.verdict(c, t);
  assert.equal(d.verdict, 'reject-coverage-loss');
  assert.equal(d.faster, true);
  assert.deepEqual(d.checks.filter(x => !x.pass).map(x => x.name), ['median hotels per stay', 'p10 hotels per stay', 'median usable offers per stay']);
});

test('verdict: fewer verified itineraries or more empty stays are rejected even when faster', () => {
  const c = X.armMetrics(X.eventsFrom(arm(10, ok, { latencyMs: 10500 })));
  assert.equal(X.verdict(c, X.armMetrics(X.eventsFrom(arm(10, ok, { latencyMs: 7000, shown: 0 })))).verdict, 'reject-coverage-loss');
  const mixed = Array.from({ length: 10 }, (_, i) => search({ stays: [ok, ok, i < 3 ? { outcome: 'no-usable-offer', hotels: 0, offers: 0, usable: 0 } : ok], latencyMs: 7000 }));
  assert.equal(X.verdict(c, X.armMetrics(X.eventsFrom(mixed))).verdict, 'reject-coverage-loss');
});

test('verdict: same coverage with fewer timeouts or lower p90 latency is accepted; same everything is no benefit', () => {
  const timeouts = Array.from({ length: 10 }, (_, i) => search({ stays: [ok, ok, i < 2 ? { outcome: 'rates-timeout', hotels: null } : ok], latencyMs: 10500 }));
  const c = X.armMetrics(X.eventsFrom([...timeouts, ...arm(10, ok, { latencyMs: 10500 })]));
  const t = X.armMetrics(X.eventsFrom(arm(20, ok, { latencyMs: 7500, providerTimeoutS: 8 })));
  assert.equal(c.stayTimeouts, 2);
  assert.equal(X.verdict(c, t).verdict, 'accept');
  assert.deepEqual(t.providerTimeoutS, [8]);
  assert.equal(X.verdict(X.armMetrics(X.eventsFrom(arm(10, ok))), X.armMetrics(X.eventsFrom(arm(10, ok)))).verdict, 'no-benefit');
});

test('analytics: stay availability is carried as non-negative integer counts only', () => {
  const telemetry = { policy: 'p', deadlineMs: 1, maxSends: 1, elapsedMs: 1, estimatedPoolSize: 1, verifiedShownCount: 0, stopReason: null, usage: {}, flightMemory: {},
    attempts: [{ attempt: 1, poolRank: 1, cities: [], legs: [], planned: {}, stage: 'x', reason: 'y', live: {}, stayOutcomes: ['ok', 'ok'],
      stayAvailability: [{ hotels: 12, offers: 40, usable: 9, providerTimeoutS: 8 }, { hotels: 'Hotel Name', offers: -1, usable: 2.5, providerTimeoutS: null }] }] };
  const ev = invocation({ query: {}, telemetry, env: {}, status: 200, latencyMs: 1, algorithmVersion: 'v', context: {}, event: {} });
  assert.deepEqual(ev.verification.attempts[0].stayAvailability, [{ hotels: 12, offers: 40, usable: 9, providerTimeoutS: 8 }, { hotels: null, offers: null, usable: null, providerTimeoutS: null }]);
  const none = invocation({ query: {}, telemetry: { ...telemetry, attempts: [{ ...telemetry.attempts[0], stayAvailability: undefined }] }, env: {}, status: 200, latencyMs: 1, algorithmVersion: 'v', context: {}, event: {} });
  assert.equal('stayAvailability' in none.verification.attempts[0], false);
});
