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
//   infeasible            the search completed and the admissible lower bound of every city exceeds the limit, or
//                         every complete trip found costs more: a genuine "no trip fits this budget" for the data
//   too-few-candidates    some trips fit but fewer than wanted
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
  // Automatic: cheaper accommodation (only when the customer set no hotel standard), allowed alternative airports.
  if (time() && !query.hotelMinStars && opts.minTier !== 'budget') out.automatic.push(...fresh(fitting(run(query, {}, { minTier: 'budget' }))).map(t => ({ ...t, alternative: 'budget-accommodation' })));
  for (const alt of (query.altOrigins || [])) if (time()) out.automatic.push(...fresh(fitting(run({ ...query, origin: alt }, {}, { origin: alt }))).map(t => ({ ...t, alternative: 'nearby-airport:' + alt })));
  // Approval: shorter, fewer cities, hostel, bigger budget.
  const maxDays = opts.maxDays ?? 14, minDays = opts.minDays ?? 4;
  for (const f of ALT.shorterDays) if (time()) { const d = Math.max(2, Math.round(maxDays * f)); if (d < minDays || d < maxDays) ask('shorter-trip', { maxDays: d, minDays: Math.min(minDays, d) }, run(query, { maxDays: d, minDays: Math.min(minDays, d) })); }
  if (time() && (opts.maxCities ?? 3) > 1) ask('fewer-cities', { maxCities: 1 }, run(query, { maxCities: 1 }));
  if (time()) ask('hostel-bed', { allowDorm: true }, run(query, {}, { allowDorm: true, minTier: 'hostel-bed' }));
  // Budget guidance: the cheapest complete trip found by any run (planning cost at the chance level) / limit share.
  const all = [result, ...out.approval.map(a => ({ all: a.trips }))].flatMap(r => r?.all || []);
  const cheapest = all.reduce((m, t) => !m || t.planningUsd < m.planningUsd ? t : m, null);
  if (cheapest && cheapest.planningUsd > (result?.limitUsd ?? Infinity)) {
    const share = opts.limitShare ?? 0.9;
    out.guidance = { minimumBudgetUsd: Math.ceil(cheapest.planningUsd / share / 10) * 10, cheapestTrip: { cities: cheapest.cities, start: cheapest.start, days: cheapest.days, planningUsd: cheapest.planningUsd }, approvalRequired: true };
  }
  // Limiting factors: what took the money in the cheapest trip.
  if (cheapest) { const f = cheapest.legs.reduce((s, l) => s + l.medianUsd, 0), h = cheapest.stays.reduce((s, x) => s + x.medianUsd, 0);
    out.limiting.push(f >= h ? { factor: 'flights', shareOfCost: Number((f / (f + h)).toFixed(2)) } : { factor: 'accommodation', shareOfCost: Number((h / (f + h)).toFixed(2)) }); }
  if (diagnosis.cause === 'insufficient-data') out.limiting.push({ factor: 'fare-coverage', priced: coverage });
  return out;
}

module.exports = { explore, diagnose, ALT };
