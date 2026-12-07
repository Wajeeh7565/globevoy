'use strict';
// GV-REC-V2-V52: hotel verification reliability (NUITEE_STAY_GRACE_MS, NUITEE_EARLY_STAYS). Offline: synthetic providers
// on a scaled clock (1 ms here stands for 100 ms in production); no provider request is made.
const test = require('node:test');
const assert = require('node:assert/strict');
const vs = require('../../backend/services/domain/live-fares/verification-session');

const wait = ms => new Promise(r => setTimeout(r, ms));
// One provider send through the session: blocked sends return null, cancelled ones reject.
async function send(verification, provider, ms) {
  const s = verification.beginSend(provider);
  if (s.blocked) return { blocked: s.blocked };
  return new Promise(resolve => {
    const t = setTimeout(() => { s.headers(200); s.finish('response'); resolve({ ok: true }); }, ms);
    verification.signal.addEventListener('abort', () => { clearTimeout(t); resolve({ cancelled: true }); }, { once: true });
  });
}
// A candidate: flights take f ms; stays take h ms (started after the flights, or at once when early).
function candidate(f, h, { early = false } = {}) {
  let pendingStay = null;
  return {
    tour: { stops: [{ cityId: 'x' }], legs: [] },
    verifyFlights: async (t, v) => { if (early) pendingStay = send(v, 'nuitee', h); const r = await send(v, 'ignav', f); return r.ok ? {} : { reason: 'fare-map-flights-not-all-live' }; },
    verifyStays: async (t, flights, v) => { const r = await (pendingStay || send(v, 'nuitee', h)); return r.ok ? {} : { stage: 'stays', reason: 'fare-map-hotels-not-all-live' }; }
  };
}
const run = (session, c) => session.verify(c.tour, { verifyFlights: c.verifyFlights, verifyStays: c.verifyStays });

test('settings: grace is off by default and capped at 6 s', () => {
  assert.equal(vs.staysGraceMs({}), 0);
  assert.equal(vs.staysGraceMs({ NUITEE_STAY_GRACE_MS: '3000' }), 3000);
  assert.equal(vs.staysGraceMs({ NUITEE_STAY_GRACE_MS: '20000' }), 6000);
  assert.equal(vs.staysGraceMs({ NUITEE_STAY_GRACE_MS: 'x' }), 0);
});

test('without grace (current behaviour) a hotel quote cut by the deadline fails the candidate and is labelled a timeout', async () => {
  const s = vs.createVerificationSession({ deadlineMs: 60, maxSends: 20 });
  const r = await run(s, candidate(20, 80));
  assert.equal(r.reason, 'stopped-live-check-time-limit');
  const snap = s.snapshot(1, 0);
  assert.equal(snap.attempts[0].hotelOutcome, 'timeout');
  assert.equal(snap.attempts[0].providerRequests.find(q => q.provider === 'nuitee').outcome, 'deadline-cancelled');
  assert.equal(snap.staysGraceMs, undefined, 'no grace fields when off');
  s.close();
});

test('with grace, a candidate whose flights passed keeps its pending hotel quote and verifies; no new send starts', async () => {
  const s = vs.createVerificationSession({ deadlineMs: 60, maxSends: 20, graceMs: 50 });
  const a = run(s, candidate(20, 80));          // stays pending at the deadline: 20 + 80 = 100 <= 60 + 50
  const b = run(s, candidate(70, 10));          // flights finish during the grace: must not start its stays
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.reason, undefined, 'verified within the grace');
  assert.equal(rb.reason, 'stopped-live-check-time-limit');
  const snap = s.snapshot(2, 1);
  assert.equal(snap.graceUsedMs, 50);
  assert.equal(snap.usage.nuitee.sends, 1, 'the grace added no provider request');
  assert.equal(snap.attempts[0].hotelOutcome, 'ok');
  s.close();
});

test('grace is not used when no candidate is waiting on hotels, and never runs past the search limit', async () => {
  const s = vs.createVerificationSession({ deadlineMs: 40, maxSends: 20, graceMs: 50 });
  const r = await run(s, candidate(80, 10));
  assert.equal(r.reason, 'stopped-live-check-time-limit');
  assert.equal(s.snapshot(1, 0).graceUsedMs, 0);
  s.close();
  const h = vs.createVerificationSession({ deadlineMs: 60, maxSends: 20, graceMs: 50, hardLimitMs: 70 });
  const r2 = await run(h, candidate(20, 80));   // only 10 ms of grace fit under the hard limit
  assert.equal(r2.reason, 'stopped-live-check-time-limit');
  assert.equal(h.snapshot(1, 0).staysGraceMs, 10);
  h.close();
});

test('a verified candidate that finished early is kept; a slow hotel elsewhere does not hold it back', async () => {
  const s = vs.createVerificationSession({ deadlineMs: 60, maxSends: 20, graceMs: 30 });
  const fast = run(s, candidate(10, 10));
  const slow = run(s, candidate(10, 500));
  const rf = await fast;
  assert.equal(rf.reason, undefined, 'returned verified before the slow one finished');
  assert.equal((await slow).reason, 'stopped-live-check-time-limit');
  s.close();
});

test('hotel outcome separates provider or deadline timeouts from genuine unavailability', () => {
  assert.equal(vs.hotelOutcome({ reason: 'ok' }, []), 'ok');
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-hotels-not-all-live' }, [{ outcome: 'timeout' }]), 'timeout');
  assert.equal(vs.hotelOutcome({ reason: 'stopped-live-check-time-limit' }, [{ outcome: 'deadline-cancelled' }]), 'timeout');
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-hotels-not-all-live' }, [{ outcome: 'response', status: 200, rateFailure: { category: 'empty-offers', httpStatus: 200 } }]), 'unavailable');
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-hotels-not-all-live' }, [{ outcome: 'response', status: 200, rateFailure: { category: 'inventory-unavailable' } }]), 'unavailable');
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-flights-not-all-live' }, []), 'not-reached');
});

test('hotel outcome: HTTP and transport failures are provider errors, never unavailability; priced over-budget stays are not unavailable', () => {
  for (const category of ['supplier-unavailable', 'rate-limited', 'authentication-failed', 'invalid-request', 'rate-response-error', 'malformed-response'])
    assert.equal(vs.hotelOutcome({ reason: 'fare-map-hotels-not-all-live' }, [{ outcome: 'response', status: 503, rateFailure: { category } }]), 'provider-error', category);
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-hotels-not-all-live' }, [{ outcome: 'transport-error' }]), 'provider-error');
  // A timeout on one stay outranks an error on another: the deadline is what the experiment changes.
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-hotels-not-all-live' }, [{ outcome: 'transport-error' }, { outcome: 'deadline-cancelled' }]), 'timeout');
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-live-hotels-exceed-protected-budget' }, [{ outcome: 'response', status: 200 }]), 'over-budget');
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-live-total-exceeds-protected-budget' }, [{ outcome: 'response', status: 200 }]), 'over-budget');
  // Offers came back and the stay rules (private room, class, fees) rejected them all.
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-hotels-not-all-live' }, [{ outcome: 'response', status: 200 }]), 'rejected');
  // Hotels quoted, then the final itinerary guard failed: not a hotel problem.
  assert.equal(vs.hotelOutcome({ reason: 'fare-map-final-business-or-date-guard' }, [{ outcome: 'response', status: 200 }]), 'other-stage');
});

test('strategies (mocked, scaled 1:100): starting hotels with the flights beats a longer deadline; an 8 s limit loses quotes', async () => {
  // Latencies drawn from the observed production quantiles (flights p50 3.3 s, hotels p50 6.0 s, p90 10.0 s, max 11.8 s).
  const flights = [33, 33, 34, 35, 36, 48, 33, 34, 65, 35];
  const hotels = [60, 45, 83, 100, 104, 30, 70, 95, 50, 118];
  const verifiedFor = async (deadlineMs, { early = false, graceMs = 0 } = {}) => {
    const s = vs.createVerificationSession({ deadlineMs, maxSends: 40, graceMs });
    const rs = await Promise.all(flights.map((f, i) => run(s, candidate(f, hotels[i], { early }))));
    s.close();
    return rs.filter(r => !r.reason).length;
  };
  const table = {};
  for (const d of [80, 150, 200, 250, 300]) table[d] = { after: await verifiedFor(d), early: await verifiedFor(d, { early: true }), grace: await verifiedFor(d, { graceMs: 40 }) };
  // Monotone in the deadline, early start never worse, and at the current 15 s early start verifies at least as many
  // as a 20 s deadline without it.
  for (const [a, b] of [[80, 150], [150, 200], [200, 250], [250, 300]]) assert.ok(table[b].after >= table[a].after);
  for (const d of Object.keys(table)) assert.ok(table[d].early >= table[d].after, `early start at ${d}`);
  assert.ok(table[150].early >= table[200].after, JSON.stringify(table));
  assert.ok(table[80].after < table[150].after, 'an 8 s deadline verifies fewer');
  assert.ok(table[150].grace >= table[150].after);
});

test('scope: the controls apply to verified team searches only unless NUITEE_RELIABILITY_SCOPE=all', () => {
  const { nuiteeReliabilityScoped } = require('../../backend/services/domain/tours/generated-tour');
  assert.equal(nuiteeReliabilityScoped({}, false), false, 'guests and members unchanged by default');
  assert.equal(nuiteeReliabilityScoped({}, true), true);
  assert.equal(nuiteeReliabilityScoped({ NUITEE_RELIABILITY_SCOPE: 'all' }, false), true);
  assert.equal(nuiteeReliabilityScoped({ NUITEE_RELIABILITY_SCOPE: 'guests' }, false), false);
});
