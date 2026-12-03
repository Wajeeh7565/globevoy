'use strict';
// GV-SERPAPI-DISCOVERY: providerPlan(search, state) - a pure function deciding, at the start of a search, which
// optional discovery providers to call. Travelpayouts (fare map), Ignav (verification) and Nuitee (stays) are
// always part of the plan and unaffected. The plan is returned with its reasons so it can be logged.
//
// search: { origin (IATA), budgetUsd, party {adults, children, infants}, nights, departureDate, returnDate, surprise }
// state:  { env, regionFloorsUsd {region: cheapest round trip per passenger, USD}, coverage {region: cached
//           destinations}, quota {serpapi: {nearCap, killed}}, health {serpapi: {open}}, remainingMs }
const { REGIONS, MEASURED_REGIONS, travelDurationFor } = require('../../providers/flights/serpapi/serpapi-explore');

const on = (env, k) => String(env[k] || '').trim().toLowerCase() === 'on';
const list = (raw, fallback) => raw ? String(raw).split(',').map(s => s.trim()).filter(Boolean) : fallback;
const num = (raw, def) => Number.isFinite(Number(raw)) && raw !== '' && raw != null ? Number(raw) : def;

function providerPlan(search = {}, state = {}) {
  const env = state.env || {};
  const reasons = [], plan = { always: ['travelpayouts', 'ignav', 'nuitee'], explore: null, deals: null, reasons };
  const exploreOn = on(env, 'SERPAPI_EXPLORE'), dealsOn = on(env, 'SERPAPI_DEALS');
  if (!exploreOn && !dealsOn) { reasons.push('serpapi-off'); return plan; }
  const q = state.quota?.serpapi || {}, h = state.health?.serpapi || {};
  if (q.killed) { reasons.push('serpapi-killed'); return plan; }
  if (q.nearCap) { reasons.push('serpapi-quota-near-cap'); return plan; }
  if (h.open) { reasons.push('serpapi-circuit-open'); return plan; }
  const minMs = num(env.SERPAPI_DISCOVERY_MIN_REMAINING_MS, 4000);
  if (Number.isFinite(state.remainingMs) && state.remainingMs < minMs) { reasons.push('serpapi-too-little-time'); return plan; }
  const origin = String(search.origin || '').toUpperCase();
  const party = search.party || {};
  const fareUnits = (party.adults || 1) + (party.children || 0) + 0.1 * (party.infants || 0);
  // Spendable for flights: ~60% of the budget after the 10% reserve (hybrid design, section 5).
  const flightShareUsd = Number(search.budgetUsd) > 0 ? Number(search.budgetUsd) * 0.9 * num(env.SERPAPI_DISCOVERY_FLIGHT_SHARE, 0.6) : null;
  const flexible = !search.departureDate && !search.returnDate;

  if (exploreOn) {
    const origins = list(env.SERPAPI_EXPLORE_ORIGINS, ['YYZ']);
    if (!origins.includes(origin)) reasons.push('explore-origin-unsupported');
    else if (!flexible) reasons.push('explore-exact-dates');
    else {
      const allowed = list(env.SERPAPI_EXPLORE_REGIONS, MEASURED_REGIONS).filter(r => REGIONS[r]);
      const floors = state.regionFloorsUsd || {}, coverage = state.coverage || {};
      const candidates = [];
      for (const region of allowed) {
        const floor = Number(floors[region]);
        if (flightShareUsd != null && Number.isFinite(floor) && floor * fareUnits > flightShareUsd) { reasons.push('explore-region-unaffordable:' + region); continue; }
        // Expected incremental value: regions the fare map covers least gain most from Explore.
        const cached = Number(coverage[region]) || 0;
        candidates.push({ region, value: 1 / (1 + cached / 25), floor: Number.isFinite(floor) ? floor : null });
      }
      candidates.sort((a, b) => b.value - a.value || a.region.localeCompare(b.region));
      const max = Math.max(0, Math.min(7, num(env.SERPAPI_EXPLORE_MAX_REGIONS, 3)));
      const regions = candidates.slice(0, max);
      if (candidates.length > max) reasons.push('explore-regions-capped');
      if (regions.length) plan.explore = { origin, regions: regions.map(r => r.region), travelDuration: travelDurationFor(search.nights),
        maxPriceUsd: flightShareUsd ? Math.ceil(flightShareUsd / fareUnits) : null, purpose: 'discovery' };
      else reasons.push('explore-no-reachable-region');
    }
  }
  if (dealsOn) {
    const origins = list(env.SERPAPI_DEALS_ORIGINS, ['YYZ']);
    if (!origins.includes(origin)) reasons.push('deals-origin-unsupported');
    else if (!flexible && !search.surprise) reasons.push('deals-exact-dates');
    else plan.deals = { origin, nights: search.nights || null, purpose: search.surprise ? 'surprise' : 'discovery' };
  }
  return plan;
}

module.exports = { providerPlan };
