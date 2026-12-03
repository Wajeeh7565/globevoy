'use strict';
// GV-REC-V2 intelligent fallback. When the planner finds fewer feasible trips than wanted, it explores alternatives
// and says why. It never exceeds the customer's budget and never relaxes a mandatory constraint silently:
//   automatic   alternatives that still satisfy every requirement the customer gave, so they can be shown as normal
//               results: other dates inside the customer's window, other destinations, a cheaper accommodation tier
//               when the customer set no hotel standard, departure airports the customer allowed (query.altOrigins).
//   approval    suggestions that change a requirement; shown only as "would you like ...?" with what changes:
//               a shorter trip than asked, fewer cities than asked, dates outside the window, a hostel bed, or a
//               larger budget (with the smallest budget that would work, from the cheapest trip found).
// Cause of a shortfall, distinguished (in this order):
//   provider-failure      the fare source the search relies on failed (reported by the caller)
//   quota-exhausted       a provider spending cap stopped requests (reported by the caller)
//   insufficient-data     no or too few priced routes from the origin in the window (coverage, not price)
//   deadline              the search was cut by its deadline before finishing (scope.truncated === 'deadline')
//   infeasible            the search completed and no trip fits even at the lower-confidence retry: a genuine
//                         "no trip fits this budget" for the data
//   near-budget           no trip fits at the planner's confidence (alpha, 0.8), but some fit on their median estimate:
//                         they are offered automatically as higher-price-risk candidates; the live check decides
//   too-few-candidates    some trips fit but fewer than wanted
const GUIDANCE_MIN_USD = 1500;
const ALT = Object.freeze({ shorterDays: [0.75, 0.5], fewerCities: true, budgetSteps: [1.1, 1.25, 1.5] });

function diagnose(result, { coverage = 0, providerFailure = false, quotaExhausted = false, want = 3 } = {}) {
  const found = result?.all?.length || 0, fits = (result?.all || []).filter(t => t.planningUsd <= result.limitUsd).length;
  if (fits >= want) return { cause: null, found, fits };
  const cause = providerFailure ? 'provider-failure' : quotaExhausted ? 'quota-exhausted' : coverage < 3 ? 'insufficient-data'
    : result?.scope?.truncated === 'deadline' ? 'deadline' : fits === 0 ? 'infeasible' : 'too-few-candidates';
  return { cause, found, fits };
}

// run(query, options, instanceOverrides) -> planner-search result; it is the caller's planner (same data, short deadline).
// Returns { automatic: [trip...], approval: [{ change, detail, trips }], diagnosis, guidance }.
function explore({ query, result, run, want = 3, opts = {}, coverage = 0, providerFailure = false, quotaExhausted = false, deadlineAt = null }) {
  const diagnosis = diagnose(result, { coverage, providerFailure, quotaExhausted, want });
  const out = { diagnosis, automatic: [], approval: [], limiting: [], guidance: null };
  if (!diagnosis.cause) return out;
  const time = () => !deadlineAt || Date.now() < deadlineAt - 50;
  const fitting = r => (r?.all || []).filter(t => t.planningUsd <= r.limitUsd).sort((a, b) => b.utility - a.utility);
  const seen = new Set((result?.all || []).filter(t => t.planningUsd <= result.limitUsd).map(t => t.key + t.start));
  const fresh = list => list.filter(t => !seen.has(t.key + t.start) && seen.add(t.key + t.start));
  const ask = (change, detail, r) => { const t = fitting(r).slice(0, want); if (t.length) out.approval.push({ change, detail, approvalRequired: true, trips: t }); };
  // Automatic: trips whose median estimate fits but not at the planner's confidence. Still bound by the budget: they
  // are offered only to the live check, which shows nothing over the protected budget.
  if (time() && diagnosis.fits === 0) { const risky = fresh(fitting(run(query, { alpha: 0.5 }))).map(t => ({ ...t, alternative: 'higher-price-risk' }));
    if (risky.length) { out.automatic.push(...risky); diagnosis.cause = 'near-budget'; } }
  // Budget guidance run (when nothing fits at all) comes before the optional alternatives: it is what the customer
  // needs most, and on a low budget the alternatives below can use up the deadline first (hands-on test, 3 Dec 2026:
  // guidance was null after 1.5-1.9 s of fallback on a 4 s deadline). The search keeps only trips within the limit,
  // so it is re-run with a wider budget: three times the customer's, at least USD 1,500 (the current engine's guidance
  // rule; three times alone still found nothing for a C$150 budget). An estimate only; nothing is offered from it.
  let guidanceRun = [];
  if (!fitting(result).length && !out.automatic.length && time())
    guidanceRun = run(query, {}, { budgetUsd: Math.max((query.budgetUsdForGuidance || opts.budgetUsd || 0) * 3, GUIDANCE_MIN_USD) }).all || [];
  // Automatic: cheaper accommodation (only when the customer set no hotel standard), allowed alternative airports.
  if (time() && !query.hotelMinStars && opts.minTier !== 'budget') out.automatic.push(...fresh(fitting(run(query, {}, { minTier: 'budget' }))).map(t => ({ ...t, alternative: 'budget-accommodation' })));
  for (const alt of (query.altOrigins || [])) if (time()) out.automatic.push(...fresh(fitting(run({ ...query, origin: alt }, {}, { origin: alt }))).map(t => ({ ...t, alternative: 'nearby-airport:' + alt })));
  // Approval: shorter, fewer cities, hostel, bigger budget.
  const maxDays = opts.maxDays ?? 14, minDays = opts.minDays ?? 4;
  for (const f of ALT.shorterDays) if (time()) { const d = Math.max(2, Math.round(maxDays * f)); if (d < minDays || d < maxDays) ask('shorter-trip', { maxDays: d, minDays: Math.min(minDays, d) }, run(query, { maxDays: d, minDays: Math.min(minDays, d) })); }
  if (time() && (opts.maxCities ?? 3) > 1) ask('fewer-cities', { maxCities: 1 }, run(query, { maxCities: 1 }));
  if (time()) ask('hostel-bed', { allowDorm: true }, run(query, {}, { allowDorm: true, minTier: 'hostel-bed' }));
  // Budget guidance: the cheapest complete trip at the planner's confidence that meets every requirement the customer
  // gave (the search and the guidance run above). Approval suggestions change a requirement (a hostel bed, a shorter
  // trip, fewer cities), so they never stand in for the minimum budget (hands-on test, 3 Dec 2026: a hostel-bed
  // suggestion that fitted left the C$1,000 search with no guidance).
  const all = (result?.all || []).concat(guidanceRun);
  const cheapest = all.reduce((m, t) => !m || t.planningUsd < m.planningUsd ? t : m, null);
  if (cheapest && cheapest.planningUsd > (result?.limitUsd ?? Infinity)) {
    const share = opts.limitShare ?? 0.9;
    out.guidance = { minimumBudgetUsd: Math.ceil(cheapest.planningUsd / share / 10) * 10, currency: 'USD', estimateOnly: true, cheapestTrip: { cities: cheapest.cities, start: cheapest.start, days: cheapest.days, planningUsd: cheapest.planningUsd }, approvalRequired: true };
  }
  // Limiting factors: what took the money in the cheapest trip.
  if (cheapest) { const f = cheapest.legs.reduce((s, l) => s + l.medianUsd, 0), h = cheapest.stays.reduce((s, x) => s + x.medianUsd, 0);
    out.limiting.push(f >= h ? { factor: 'flights', shareOfCost: Number((f / (f + h)).toFixed(2)) } : { factor: 'accommodation', shareOfCost: Number((h / (f + h)).toFixed(2)) }); }
  if (diagnosis.cause === 'insufficient-data') out.limiting.push({ factor: 'fare-coverage', priced: coverage });
  return out;
}

module.exports = { explore, diagnose, ALT, GUIDANCE_MIN_USD };
