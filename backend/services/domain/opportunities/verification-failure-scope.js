'use strict';
// How long a failed live check should keep a route out of Shuffle, by reason. Scoped to the
// same search (origin, budget, party, dates: the page keys the history by search) and always
// temporary; nothing is excluded permanently.
//   transient  -> not excluded: our own limits, provider errors or incomplete evidence say
//                 nothing about the route (deadline, send budget, provider unavailable).
//   price      -> 30 min: live total above the protected 90% (prices move).
//   availability -> 30 min: no live flight / hotel for those dates (inventory moves).
//   schedule   -> 6 h: the live itinerary breaks a stay or business rule (schedules change slowly).
// Unknown reasons are treated as transient (never exclude on a guess).
const MIN = 60000;
const SCOPES = Object.freeze({ transient: 0, price: 30 * MIN, availability: 30 * MIN, schedule: 6 * 60 * MIN });
const RULES = [
  [/^(stopped-|verification-)|^provider-|feature-disabled|missing-verified-budget-evidence|incomplete-or-mismatched-live-evidence/, 'transient'],
  [/exceed.*protected-budget/, 'price'],
  [/flights-not-all-live|hotels-not-all-live|return-flight-unconfirmed|hotel-cost-unavailable/, 'availability'],
  [/business-or-date-guard|arrival-or-stay-conflict|incomplete-live-itinerary/, 'schedule']
];
function scopeOf(reason) { const r = String(reason || ''); if (!r || r === 'ok') return null; for (const [re, s] of RULES) if (re.test(r)) return s; return 'transient'; }
// checked: Map/entries of [routeKey, reason]. Returns only routes worth excluding.
function failedRoutes(checked) {
  const out = [];
  for (const [route, reason] of checked) { const scope = scopeOf(reason); if (scope && SCOPES[scope] > 0) out.push({ route, scope, retryAfterMs: SCOPES[scope] }); }
  return out;
}
// A hotel check that failed only because the supplier errored (authentication, rate limit,
// request or supplier failure, malformed reply) says nothing about the route, so it is
// transient. Only a documented inventory outcome (code 2001 / empty offers) keeps the
// availability scope. Uses the safe rate classifications from nuitee-rate-outcome.
const INVENTORY = new Set(['inventory-unavailable', 'empty-offers']);
function routeReason(result) {
  const reason = result?.reason || 'ok';
  const failures = result?.verification?.attempt?.stayRateFailures || [];
  if (failures.length && scopeOf(reason) === 'availability' && failures.some(f => !INVENTORY.has(f?.category)))
    return 'provider-stay-rate-' + (failures.find(f => !INVENTORY.has(f?.category)).category || 'error');
  return reason;
}
module.exports = { SCOPES, scopeOf, failedRoutes, routeReason };
