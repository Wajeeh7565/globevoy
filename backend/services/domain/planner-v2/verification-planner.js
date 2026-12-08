'use strict';
// GV-REC-V2-013: which trips get a paid live check, and in what order.
// p(pass) for a trip is the calibrated probability that its live total stays within the protected budget
// (trip.pWithinLimit from the planner: flights and stays as calibrated lognormals, Fenton-Wilkinson sum).
// Greedy, per round: choose the trip with the highest  p(pass) x value x novelty x completion / cost,
//   value       its ranking score (normalised to the best),
//   novelty     1 - its highest similarity to trips already chosen (so a passing page is also a varied page),
//   completion  the chance its live check finishes before the deadline (see completion below),
//   cost        sequential checks only: sqrt(NEW provider sends), legs (Ignav) + stays (Nuitee) not already scheduled
//               by a chosen trip (shared prices are fetched once). With hotel prefetch the cost is 1 (see below).
// A round checks (trips still wanted + spare) in parallel; it stops at `want` passes, `maxChecks` trips, `maxSends`
// provider requests or the deadline. The live check itself is the existing one (Ignav flights, Nuitee hotels),
// passed in as verify(trip) -> { pass, liveUsd, reason }.
//
// Time to verify depends on how hotels are fetched.
// - Sequential (no prefetch; the default here): hotel quotes start after the flights and were about 9-10 s each in
//   the first hands-on session (3 Dec 2026), against a 15 s check deadline, so a trip with two or three stays was
//   usually cut before its hotels came back (7 of 12 hotel requests cancelled). Each stay beyond the first halves a
//   trip's chance (STAY_TIME_FACTOR), and new sends cost sqrt(sends).
// - Prefetch (PLANNER_V2_HOTEL_PREFETCH=on, V44; GV-REC-V2-HANDS-ON-FIX-3): every stay's hotel request starts when the
//   check starts (93-197 ms in), in parallel with the flights, against a 22 s deadline. A trip finishes when its
//   slowest hotel returns, so each extra stay multiplies the chance by one hotel request's on-time rate: 11 of the 12
//   Nuitee requests that completed in the V44 searches (3 Dec 2026) returned in time, one timed out at 12 s, so
//   STAY_COMPLETION_PREFETCH = 0.9 (rounded down). Extra legs and stays add no waiting time, and provider spend is
//   already bounded by maxSends (and by the Ignav quota caps), so no further per-send cost is charged. Charging both
//   halving and sqrt(sends) kept the best-ranked two- and three-city trips out of the order (offline replay of the
//   V44 searches with the calendar, 4 Dec 2026). A trip is never removed for its number of stays; the sends cap still
//   applies to every trip.
const STAY_TIME_FACTOR = 0.5;
const STAY_COMPLETION_PREFETCH = 0.9;
function quickness(trip) { return STAY_TIME_FACTOR ** Math.max(0, (trip.stays?.length || 1) - 1); }
function completion(trip, { hotelPrefetch = false } = {}) {
  return hotelPrefetch ? STAY_COMPLETION_PREFETCH ** Math.max(0, (trip.stays?.length || 1) - 1) : quickness(trip);
}

function sendsOf(trip) { return [...trip.legs.map(l => `F:${l.from}>${l.to}@${l.date}`), ...trip.stays.map(s => `H:${s.city}@${s.checkIn}#${s.nights}`)]; }
function flightSendsOf(trip) { return trip.legs.map(l => `F:${l.from}>${l.to}@${l.date}`); }

// Live prices are correlated: a trip that fails usually fails on a city's hotel or a route's fares, so trips that share
// a city with a failed trip are discounted (x0.5 per shared failed city), and a trip with the same cities as one already
// chosen counts as hardly new (novelty floor 0.1). Shared sends lower a trip's cost only by sqrt(fresh sends), so
// sharing legs never outweighs variety.
// GV-V54 Phase 2 (ignavEfficient): accounts for marginal new Ignav flight requests even under hotelPrefetch (rewarding
// shared outbound/return flight legs without sacrificing diversity) and discounts very low pWithinLimit (< 0.50) so
// doomed over-budget candidates do not burn Ignav quota ahead of feasible alternatives.
function choose(left, chosen, { maxSends, sends, similarity, ctx, failedCities, best, hotelPrefetch, ignavEfficient = false, multiCityEvidence = false }) {
  let bi = -1, bs = -Infinity;
  const hasMultiChosen = chosen.some(c => (c.cities?.length || 0) >= 2);
  left.forEach((t, i) => {
    const fresh = sendsOf(t).filter(k => !sends.set.has(k)).length;
    if (sends.n + fresh > maxSends) return;
    const value = Math.max(0.05, (t.ranking?.score ?? 1) / best), novelty = 1 - Math.max(0, ...chosen.map(c => similarity(c, t, ctx)));
    const same = chosen.some(c => c.cities.length === t.cities.length && c.cities.every((x, j) => x === t.cities[j]));
    const risk = 0.5 ** t.cities.filter(c => failedCities.has(c)).length;
    const pPass = t.pWithinLimit ?? 0.5;
    const confidence = ignavEfficient && pPass < 0.5 ? pPass * pPass * 2 : pPass;
    const flightKeys = flightSendsOf(t);
    const sharedFlights = chosen.length ? flightKeys.filter(k => sends.set.has(k)).length : 0;
    // Never penalize the lead candidate for multi-city leg count; on subsequent candidates reward shared Ignav legs.
    const shareBonus = ignavEfficient && hotelPrefetch && sharedFlights > 0 ? 1 + 0.08 * sharedFlights : 1;
    // GV-V55 (multiCityEvidence): prevent cheap 3-send single-city candidates from systematically crowding out a
    // realistic, high-evidence multi-city candidate (pWithinLimit >= 0.65 and score >= 72% of best) from the top 2
    // verification slots, without ever forcing weak or over-budget multi-city trips.
    let multiBonus = 1;
    let comp = completion(t, { hotelPrefetch });
    if (multiCityEvidence && !hasMultiChosen && chosen.length < 3 && (t.cities?.length || 0) >= 2 && pPass >= 0.65 && value >= 0.72) {
      comp = hotelPrefetch ? 1 : Math.max(comp, 0.75);
      multiBonus = chosen.length === 0 ? (pPass >= 0.78 ? 1.15 : 1.05) : 1.35;
    }
    const cost = hotelPrefetch ? 1 : Math.sqrt(Math.max(1, fresh));
    const sc = confidence * risk * value * Math.max(0.1, same ? 0.1 : novelty) * comp * shareBonus * multiBonus / cost;
    if (sc > bs + 1e-12) { bs = sc; bi = i; }
  });
  return bi;
}
const take = (t, chosen, sends) => { for (const k of sendsOf(t)) if (!sends.set.has(k)) { sends.set.add(k); sends.n++; } chosen.push(t); };

function plan(ranked, { want = 3, spare = 2, maxChecks = 8, maxSends = 20, similarity = () => 0, ctx = null, failedCities = new Set(), hotelPrefetch = false, ignavEfficient = false, multiCityEvidence = false } = {}) {
  const best = Math.max(1e-9, ...ranked.map(t => t.ranking?.score ?? 1));
  const chosen = [], sends = { set: new Set(), n: 0 }, left = [...ranked];
  while (chosen.length < maxChecks && left.length) {
    const bi = choose(left, chosen, { maxSends, sends, similarity, ctx, failedCities, best, hotelPrefetch, ignavEfficient, multiCityEvidence });
    if (bi < 0) break;
    take(left.splice(bi, 1)[0], chosen, sends);
  }
  const expectedPasses = chosen.reduce((s, t) => s + (t.pWithinLimit ?? 0.5), 0);
  const flightSends = [...sends.set].filter(k => k.startsWith('F:')).length;
  return { order: chosen, sends: sends.n, flightSends, expectedPasses: Number(expectedPasses.toFixed(3)), want, spare, model: hotelPrefetch ? 'prefetch' : 'sequential' };
}

// Runs the checks in rounds with the caller's live verifier, re-planning each round from what failed. Returns shown
// trips and what was spent.
async function execute(ranked, verify, { want = 3, spare = 2, maxChecks = 8, maxSends = 20, deadlineAt = null, similarity = () => 0, ctx = null, hotelPrefetch = false, ignavEfficient = false, multiCityEvidence = false } = {}) {
  const best = Math.max(1e-9, ...ranked.map(t => t.ranking?.score ?? 1));
  const shown = [], failures = [], chosen = [], sends = { set: new Set(), n: 0 }, left = [...ranked], failedCities = new Set();
  let checks = 0, rounds = 0, cut = null;
  while (shown.length < want && left.length && checks < maxChecks) {
    if (deadlineAt && Date.now() >= deadlineAt) { cut = 'deadline'; break; }
    // Batch size adapts to the calibrated pass probability: trips are added until the expected passes cover the
    // trips still wanted plus a margin (0.15 when ignavEfficient and lead is confident, else 0.3), never more than (missing + spare).
    const missing = want - shown.length;
    const effectiveSpare = ignavEfficient && want === 1 && (left[0]?.pWithinLimit ?? 0) >= 0.78 ? 0 : (want > 1 ? spare : 0);
    const n = Math.min(missing + effectiveSpare, maxChecks - checks), batch = [];
    let expected = 0;
    const margin = ignavEfficient ? 0.15 : 0.3;
    while (batch.length < n && left.length && (batch.length < missing || expected < missing + margin)) {
      const bi = choose(left, chosen, { maxSends, sends, similarity, ctx, failedCities, best, hotelPrefetch, ignavEfficient, multiCityEvidence }); if (bi < 0) break;
      const t = left.splice(bi, 1)[0]; take(t, chosen, sends); batch.push(t); expected += (t.pWithinLimit ?? 0.5) * 0.5 ** t.cities.filter(c => failedCities.has(c)).length; }
    if (!batch.length) break;
    rounds++;
    const results = await Promise.all(batch.map(t => Promise.resolve(verify(t)).catch(e => ({ pass: false, reason: 'verify-error:' + (e?.message || e) }))));
    batch.forEach((t, k) => { checks++; const r = results[k];
      if (r.pass && shown.length < want) shown.push({ trip: t, liveUsd: r.liveUsd });
      else if (!r.pass) { failures.push({ key: t.key, reason: r.reason || 'over-budget' }); t.cities.forEach(c => failedCities.add(c)); } });
  }
  const flightSendsUsed = [...sends.set].filter(k => k.startsWith('F:')).length;
  return { shown, checks, rounds, sendsUsed: sends.n, flightSendsUsed, failures, truncated: cut, order: chosen };
}

module.exports = { plan, execute, sendsOf, flightSendsOf, quickness, completion, STAY_TIME_FACTOR, STAY_COMPLETION_PREFETCH };
