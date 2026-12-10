'use strict';
// GV-SERPAPI-DISCOVERY: SerpApi Explore and Deals as discovery sources for the fare-map optimizer.
// They add ESTIMATED candidate fares; they never replace verification. Every leg of a shown trip is still
// priced live by Ignav and every stay by Nuitee, exactly as today; trips are ranked by the optimizer on total
// vacation value within budget. Deals' discount is never used.
//
// Flags (all off by default): SERPAPI_EXPLORE=on, SERPAPI_DEALS=on, and SERPAPI_DISCOVERY=on to feed the
// optimizer (without it, the plan is computed and logged only).
const { providerPlan } = require('./provider-plan');
const { exploreParams, normalizeExplore } = require('../../providers/flights/serpapi/serpapi-explore');
const { dealsParams, normalizeDeals } = require('../../providers/flights/serpapi/serpapi-deals');
const { toPartyTotal } = require('../pricing/price-basis');
const { createSearchSpend } = require('../../providers/shared/provider-quota');

const on = (env, k) => String(env[k] || '').trim().toLowerCase() === 'on';
function teamPilotEnabled(env, options = {}) {
  return !options.publicV2 && Boolean(options.plannerV2Team) && options.plannerV2Mode === 'on' &&
    on(env, 'SERPAPI_DISCOVERY') && on(env, 'SERPAPI_EXPLORE_PILOT') && on(env, 'SERPAPI_EXPLORE');
}
function enabled(env = process.env) { return on(env, 'SERPAPI_DISCOVERY') && (on(env, 'SERPAPI_EXPLORE') || on(env, 'SERPAPI_DEALS')); }

// A round-trip discovery row becomes two one-way optimizer rows (out and home), each half the per-passenger
// round-trip price. The split is an estimate; Ignav prices each leg live before anything is shown.
function toOptimizerRows(row, origin, observedAt) {
  const half = row.priceUsd / 2;
  const base = { priceUsd: half, stops: row.stops, durationMinutes: row.durationMinutes, observedAt, source: row.source, estimateOnly: true,
    priceBasis: 'per-passenger-half-round-trip', discoveryNights: row.nights };
  return [
    { ...base, origin, destination: row.destination, month: row.departureDate.slice(0, 7), departureDate: row.departureDate },
    { ...base, stops: null, durationMinutes: null, origin: row.destination, destination: origin, month: row.returnDate.slice(0, 7), departureDate: row.returnDate }
  ];
}

// -> { rows: Map('ORIGIN#YYYY-MM' -> rows), plan, stats, candidates }
async function collect(search, deps) {
  const env = deps.env || process.env, clock = deps.clock || Date.now;
  const plan = providerPlan(search, { ...deps.state, env, remainingMs: deps.remainingMs });
  const deadline = Math.min(8000, deps.remainingMs ?? Infinity, Number(env.SERPAPI_DISCOVERY_DEADLINE_MS) || 5000);
  const stats = { explore: { requests: 0, ok: 0, rows: 0 }, deals: { requests: 0, ok: 0, rows: 0 }, reasons: plan.reasons };
  const out = new Map(), candidates = [];
  if (!plan.explore && !plan.deals) return { rows: out, plan, stats, candidates };
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (deps.signal?.aborted) return { rows: out, plan, stats, candidates };
  deps.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, Math.max(1, deadline));
  timer.unref?.();
  const endpointUnits = name => Number(env['SERPAPI_QUOTA_' + name + '_UNITS'] || 1);
  const plannedUnits = (plan.explore?.regions.length || 0) * endpointUnits('EXPLORE') + (plan.deals ? endpointUnits('DEALS') : 0);
  const searchSpend = createSearchSpend({ serpapi: plannedUnits });
  const observedAt = new Date(clock()).toISOString();
  const common = { env, signal: controller.signal, searchSpend, spendLedger: deps.spendLedger, verification: deps.verification };
  const tasks = [];
  const byItinerary = new Map();
  const origin = (plan.explore || plan.deals).origin;
  const publish = incoming => {
    if (controller.signal.aborted) return;
    for (const row of incoming) {
      const key = [origin, row.destination, row.departureDate, row.returnDate].join('|');
      if (!byItinerary.has(key) || byItinerary.get(key).priceUsd > row.priceUsd) byItinerary.set(key, row);
    }
    if (typeof deps.onRows === 'function') deps.onRows(optimizerPartitions(byItinerary.values(), search, deps, observedAt, origin).rows);
  };
  if (plan.explore) for (const region of plan.explore.regions) tasks.push((async () => {
    stats.explore.requests++;
    const r = await deps.client.search('google_travel_explore', exploreParams({ origin: plan.explore.origin, region, nights: search.nights, maxPriceUsd: plan.explore.maxPriceUsd }), { ...common, quotaPurpose: plan.explore.purpose });
    if (!r.ok) { stats.explore[r.reason] = (stats.explore[r.reason] || 0) + 1; return []; }
    stats.explore.ok++;
    publish(normalizeExplore(r.body, { origin: plan.explore.origin, env }).rows);
  })());
  if (plan.deals) tasks.push((async () => {
    stats.deals.requests++;
    const r = await deps.client.search('google_flights_deals', dealsParams({ origin: plan.deals.origin, nights: search.nights }), { ...common, quotaPurpose: plan.deals.purpose });
    if (!r.ok) { stats.deals[r.reason] = (stats.deals[r.reason] || 0) + 1; return []; }
    stats.deals.ok++;
    publish(normalizeDeals(r.body, { origin: plan.deals.origin, env }).rows);
  })());
  try { await Promise.all(tasks); }
  finally { clearTimeout(timer); deps.signal?.removeEventListener('abort', abort); }
  const result = optimizerPartitions(byItinerary.values(), search, deps, observedAt, origin);
  for (const row of result.candidates) stats[row.source === 'serpapi-explore' ? 'explore' : 'deals'].rows++;
  return { ...result, plan, stats };
}

function optimizerPartitions(unique, search, deps, observedAt, origin = search.origin) {
  const out = new Map(), candidates = [];
  const eligible = deps.eligibleAirport || (() => true);
  const party = search.party || { adults: 1 };
  const allowedDates = Array.isArray(deps.departureDates) ? new Set(deps.departureDates) : null;
  for (const row of unique) {
    if (!eligible(row.destination) || (allowedDates && !allowedDates.has(row.departureDate)) ||
        (search.requestedMonth && !row.departureDate.startsWith(search.requestedMonth + '-')) ||
        (search.departureDate && row.departureDate !== search.departureDate) ||
        (search.returnDate && row.returnDate !== search.returnDate) ||
        (deps.minDays != null && row.nights < deps.minDays) || (deps.maxDays != null && row.nights > deps.maxDays)) continue;
    // Party price for display/ranking of discovery candidates: per-passenger estimate x party, never verified.
    const total = toPartyTotal({ kind: 'flight', amount: row.priceUsd, currency: 'USD', people: 'per-passenger', taxes: 'included', fees: 'unknown',
      confidence: 'estimated', source: row.source, id: row.source + ':' + row.destination + ':' + row.departureDate }, party);
    candidates.push({ ...row, partyFlightUsd: total.ok ? total.amountUsd : null, verified: false });
    // Rows keyed under the search's origin code (the optimizer reads partitions by its origin code).
    for (const r of toOptimizerRows(row, deps.originCode || origin, observedAt)) {
      const key = r.origin + '#' + r.month;
      if (!out.has(key)) out.set(key, []);
      out.get(key).push(r);
    }
  }
  return { rows: out, candidates };
}

// "Surprise me": Deals candidates ranked on whole-trip affordability (flight party estimate + planning stay
// estimate within budget), never on Google's discount.
function rankSurprise(candidates, { budgetUsd, stayUsd }) {
  return candidates
    .filter(c => c.source === 'serpapi-deals' && Number.isFinite(c.partyFlightUsd))
    .map(c => ({ ...c, tripUsd: c.partyFlightUsd + (Number(stayUsd(c.destination, c.nights)) || Infinity) }))
    .filter(c => Number.isFinite(c.tripUsd) && c.tripUsd <= budgetUsd * 0.9)
    .sort((a, b) => (b.tripUsd / budgetUsd) - (a.tripUsd / budgetUsd) || a.destination.localeCompare(b.destination));
}

// Search-time entry point used by generated-tour.js: query -> collect(). Never throws.
let sharedClient = null;
function airportOf(origin) { const m = /\(([A-Z]{3})\)\s*$/.exec(String(origin || '')) || /^([A-Z]{3})$/.exec(String(origin || '').trim()); return m ? m[1] : null; }
async function forQuery(query = {}, deps = {}) {
  const env = deps.env || process.env;
  try {
    const { currencyToUsdRate } = require('../pricing/budget-presentation');
    const { normalizeParty } = require('../pricing/traveller-pricing');
    const party = normalizeParty(query);
    if (!enabled(env)) return { rows: new Map(), plan: null, stats: { reasons: ['serpapi-off'] }, candidates: [] };
    const search = { origin: deps.physicalOrigin || airportOf(query.origin), budgetUsd: deps.budgetUsd ?? Number(query.budget) * currencyToUsdRate(query.currency || 'USD'),
      party: { adults: party.adults, children: party.children, infants: party.infants }, nights: Number(query.totalNights || query.nights) || null,
      requestedMonth: query.month || null, departureDate: query.departureDate || null, returnDate: query.returnDate || null,
      flexible: !query.returnDate && (!query.departureDate || query.dateMode === 'flexible'),
      surprise: /^(1|true|yes)$/i.test(String(query.surprise || '')) };
    if (!search.origin) return { rows: new Map(), plan: null, stats: { reasons: ['origin-not-an-airport'] }, candidates: [] };
    sharedClient ||= require('../../providers/flights/serpapi/serpapi-client').createSerpApiClient();
    const client = deps.client || sharedClient;
    return await collect(search, { ...deps, env, client, state: { ...(deps.state || {}), health: { serpapi: client.health?.() || {} } } });
  } catch (_) { return { rows: new Map(), plan: null, stats: { reasons: ['discovery-error'] }, candidates: [] }; }
}

const secondPassOn = (env = process.env) => on(env, 'SERPAPI_DISCOVERY_SECOND_PASS');

module.exports = { enabled, teamPilotEnabled, secondPassOn, collect, forQuery, toOptimizerRows, rankSurprise, _internal: { airportOf } };
