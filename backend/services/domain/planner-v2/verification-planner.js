'use strict';
// GV-REC-V2-013: which trips get a paid live check, and in what order.
// p(pass) for a trip is the calibrated probability that its live total stays within the protected budget
// (trip.pWithinLimit from the planner: flights and stays as calibrated lognormals, Fenton-Wilkinson sum).
// Greedy, per round: choose the trip with the highest  p(pass) x value x novelty  per NEW provider send, where
//   value   its ranking score (normalised to the best),
//   novelty 1 - its highest similarity to trips already chosen (so a passing page is also a varied page),
//   sends   legs (Ignav) + stays (Nuitee) not already scheduled by a chosen trip (shared prices are fetched once).
// A round checks (trips still wanted + spare) in parallel; it stops at `want` passes, `maxChecks` trips, `maxSends`
// provider requests or the deadline. The live check itself is the existing one (Ignav flights, Nuitee hotels),
// passed in as verify(trip) -> { pass, liveUsd, reason }.
function sendsOf(trip) { return [...trip.legs.map(l => `F:${l.from}>${l.to}@${l.date}`), ...trip.stays.map(s => `H:${s.city}@${s.checkIn}#${s.nights}`)]; }

function plan(ranked, { want = 3, spare = 2, maxChecks = 8, maxSends = 20, similarity = () => 0, ctx = null } = {}) {
  const best = Math.max(1e-9, ...ranked.map(t => t.ranking?.score ?? 1));
  const chosen = [], scheduled = new Set(), left = [...ranked];
  let sends = 0;
  while (chosen.length < maxChecks && left.length) {
    let bi = -1, bs = -Infinity;
    left.forEach((t, i) => {
      const fresh = sendsOf(t).filter(k => !scheduled.has(k)).length;
      if (sends + fresh > maxSends) return;
      const value = Math.max(0.05, (t.ranking?.score ?? 1) / best), novelty = 1 - Math.max(0, ...chosen.map(c => similarity(c, t, ctx)));
      const s = (t.pWithinLimit ?? 0.5) * value * Math.max(0.1, novelty) / Math.max(1, fresh);
      if (s > bs + 1e-12) { bs = s; bi = i; }
    });
    if (bi < 0) break;
    const t = left.splice(bi, 1)[0];
    for (const k of sendsOf(t)) if (!scheduled.has(k)) { scheduled.add(k); sends++; }
    chosen.push(t);
  }
  const expectedPasses = chosen.reduce((s, t) => s + (t.pWithinLimit ?? 0.5), 0);
  return { order: chosen, sends, expectedPasses: Number(expectedPasses.toFixed(3)), want, spare };
}

// Runs the checks in rounds with the caller's live verifier. Returns shown trips and what was spent.
async function execute(ranked, verify, { want = 3, spare = 2, maxChecks = 8, maxSends = 20, deadlineAt = null, similarity, ctx } = {}) {
  const p = plan(ranked, { want, spare, maxChecks, maxSends, similarity, ctx });
  const shown = [], failures = [], done = new Set();
  let checks = 0, rounds = 0, i = 0, cut = null;
  while (shown.length < want && i < p.order.length) {
    if (deadlineAt && Date.now() >= deadlineAt) { cut = 'deadline'; break; }
    const n = Math.min(want - shown.length + (want > 1 ? spare : 0), p.order.length - i);
    const batch = p.order.slice(i, i + n); i += n; rounds++;
    const results = await Promise.all(batch.map(t => Promise.resolve(verify(t)).catch(e => ({ pass: false, reason: 'verify-error:' + (e?.message || e) }))));
    batch.forEach((t, k) => { checks++; for (const s of sendsOf(t)) done.add(s); const r = results[k];
      if (r.pass && shown.length < want) shown.push({ trip: t, liveUsd: r.liveUsd }); else if (!r.pass) failures.push({ key: t.key, reason: r.reason || 'over-budget' }); });
  }
  return { shown, checks, rounds, sendsUsed: done.size, plannedSends: p.sends, expectedPasses: p.expectedPasses, failures, truncated: cut };
}

module.exports = { plan, execute, sendsOf };
