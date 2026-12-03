'use strict';
// GV-REC-V2-013: which trips get a paid live check, and in what order.
// p(pass) for a trip is the calibrated probability that its live total stays within the protected budget
// (trip.pWithinLimit from the planner: flights and stays as calibrated lognormals, Fenton-Wilkinson sum).
// Greedy, per round: choose the trip with the highest  p(pass) x value x novelty x quickness / sqrt(NEW provider sends),
//   value     its ranking score (normalised to the best),
//   novelty   1 - its highest similarity to trips already chosen (so a passing page is also a varied page),
//   quickness 0.5 per stay beyond the first (hotel quotes are the slow part of the check; see quickness below),
//   sends     legs (Ignav) + stays (Nuitee) not already scheduled by a chosen trip (shared prices are fetched once).
// A round checks (trips still wanted + spare) in parallel; it stops at `want` passes, `maxChecks` trips, `maxSends`
// provider requests or the deadline. The live check itself is the existing one (Ignav flights, Nuitee hotels),
// passed in as verify(trip) -> { pass, liveUsd, reason }.
// Time to verify. Hotel quotes are the slow part of the live check: about 9-10 s each in the first hands-on session
// (3 Dec 2026), against a 15 s check deadline, so a trip with two or three stays was usually cut before its hotels
// came back (7 of 12 hotel requests cancelled). Each stay beyond the first halves a trip's place in the order; it is
// never removed.
const STAY_TIME_FACTOR = 0.5;
function quickness(trip) { return STAY_TIME_FACTOR ** Math.max(0, (trip.stays?.length || 1) - 1); }

function sendsOf(trip) { return [...trip.legs.map(l => `F:${l.from}>${l.to}@${l.date}`), ...trip.stays.map(s => `H:${s.city}@${s.checkIn}#${s.nights}`)]; }

// Live prices are correlated: a trip that fails usually fails on a city's hotel or a route's fares, so trips that share
// a city with a failed trip are discounted (x0.5 per shared failed city), and a trip with the same cities as one already
// chosen counts as hardly new (novelty floor 0.1). Shared sends lower a trip's cost only by sqrt(fresh sends), so
// sharing legs never outweighs variety.
function choose(left, chosen, { maxSends, sends, similarity, ctx, failedCities, best }) {
  let bi = -1, bs = -Infinity;
  left.forEach((t, i) => {
    const fresh = sendsOf(t).filter(k => !sends.set.has(k)).length;
    if (sends.n + fresh > maxSends) return;
    const value = Math.max(0.05, (t.ranking?.score ?? 1) / best), novelty = 1 - Math.max(0, ...chosen.map(c => similarity(c, t, ctx)));
    const same = chosen.some(c => c.cities.length === t.cities.length && c.cities.every((x, j) => x === t.cities[j]));
    const risk = 0.5 ** t.cities.filter(c => failedCities.has(c)).length;
    const sc = (t.pWithinLimit ?? 0.5) * risk * value * Math.max(0.1, same ? 0.1 : novelty) * quickness(t) / Math.sqrt(Math.max(1, fresh));
    if (sc > bs + 1e-12) { bs = sc; bi = i; }
  });
  return bi;
}
const take = (t, chosen, sends) => { for (const k of sendsOf(t)) if (!sends.set.has(k)) { sends.set.add(k); sends.n++; } chosen.push(t); };

function plan(ranked, { want = 3, spare = 2, maxChecks = 8, maxSends = 20, similarity = () => 0, ctx = null, failedCities = new Set() } = {}) {
  const best = Math.max(1e-9, ...ranked.map(t => t.ranking?.score ?? 1));
  const chosen = [], sends = { set: new Set(), n: 0 }, left = [...ranked];
  while (chosen.length < maxChecks && left.length) {
    const bi = choose(left, chosen, { maxSends, sends, similarity, ctx, failedCities, best });
    if (bi < 0) break;
    take(left.splice(bi, 1)[0], chosen, sends);
  }
  const expectedPasses = chosen.reduce((s, t) => s + (t.pWithinLimit ?? 0.5), 0);
  return { order: chosen, sends: sends.n, expectedPasses: Number(expectedPasses.toFixed(3)), want, spare };
}

// Runs the checks in rounds with the caller's live verifier, re-planning each round from what failed. Returns shown
// trips and what was spent.
async function execute(ranked, verify, { want = 3, spare = 2, maxChecks = 8, maxSends = 20, deadlineAt = null, similarity = () => 0, ctx = null } = {}) {
  const best = Math.max(1e-9, ...ranked.map(t => t.ranking?.score ?? 1));
  const shown = [], failures = [], chosen = [], sends = { set: new Set(), n: 0 }, left = [...ranked], failedCities = new Set();
  let checks = 0, rounds = 0, cut = null;
  while (shown.length < want && left.length && checks < maxChecks) {
    if (deadlineAt && Date.now() >= deadlineAt) { cut = 'deadline'; break; }
    // Batch size adapts to the calibrated pass probability: trips are added until the expected passes cover the
    // trips still wanted plus a 0.3 margin, never more than (missing + spare).
    const missing = want - shown.length, n = Math.min(missing + (want > 1 ? spare : 0), maxChecks - checks), batch = [];
    let expected = 0;
    while (batch.length < n && left.length && (batch.length < missing || expected < missing + 0.3)) {
      const bi = choose(left, chosen, { maxSends, sends, similarity, ctx, failedCities, best }); if (bi < 0) break;
      const t = left.splice(bi, 1)[0]; take(t, chosen, sends); batch.push(t); expected += (t.pWithinLimit ?? 0.5) * 0.5 ** t.cities.filter(c => failedCities.has(c)).length; }
    if (!batch.length) break;
    rounds++;
    const results = await Promise.all(batch.map(t => Promise.resolve(verify(t)).catch(e => ({ pass: false, reason: 'verify-error:' + (e?.message || e) }))));
    batch.forEach((t, k) => { checks++; const r = results[k];
      if (r.pass && shown.length < want) shown.push({ trip: t, liveUsd: r.liveUsd });
      else if (!r.pass) { failures.push({ key: t.key, reason: r.reason || 'over-budget' }); t.cities.forEach(c => failedCities.add(c)); } });
  }
  return { shown, checks, rounds, sendsUsed: sends.n, failures, truncated: cut, order: chosen };
}

module.exports = { plan, execute, sendsOf, quickness, STAY_TIME_FACTOR };
