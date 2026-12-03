'use strict';
// GV-REC-WEEK1 (FARE_MAP_LAYOVER_RULE=on, off by default). The 30 November 2026 product meeting agreed:
//   - prefer reasonably priced direct flights;
//   - a connection under 4 hours is normal (FARE_MAP_MAX_CONNECTION_MIN, default 240);
//   - a connection from 4 to 24 hours is never shown;
//   - a connection of 24 hours or more is not an ordinary connecting flight: it is flagged as a
//     possible stopover (a visit to the connecting city). Week 1 only flags it; V2 plans real stopovers
//     with a hotel, the city's own stay length, entry rules, the onward flight and the whole budget.
// A same-ticket connection is the only protected one; nothing here assumes two separate tickets are
// protected. The rule picks among the itineraries Ignav already returned (up to 12 per leg), so it
// adds no provider request.

const num = (value, fallback, lo, hi) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : fallback;
};
const STOPOVER_MIN = 24 * 60;

function layoverRule(env = process.env) {
  if (String(env.FARE_MAP_LAYOVER_RULE || '').trim().toLowerCase() !== 'on') return null;
  return {
    maxStops: Math.trunc(num(env.FARE_MAP_MAX_STOPS, 1, 0, 2)),
    // Longest normal connection; must stay below a day so the 24-hour stopover band stays separate.
    maxConnectionMin: num(env.FARE_MAP_MAX_CONNECTION_MIN, 240, 30, STOPOVER_MIN - 1),
    // A direct flight is preferred when it costs at most this much more than the cheapest acceptable one.
    directPremiumPct: num(env.FARE_MAP_DIRECT_PREMIUM_PCT, 15, 0, 100)
  };
}

// Local wall-clock minutes for "YYYY-MM-DDTHH:MM[:SS]" (offset ignored: a connection departs from the
// airport where the previous segment arrived, so both times share that airport's clock).
function localMinutes(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(value || ''));
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000;
}

// Minutes at each connection (null where times are missing); when times are missing but the total and
// every segment duration are known, the total ground time is derived.
function connectionMinutes(fare = {}) {
  const segments = Array.isArray(fare.segments) ? fare.segments : [];
  const out = [];
  for (let i = 1; i < segments.length; i++) {
    const arrive = localMinutes(segments[i - 1].arriveLocal), depart = localMinutes(segments[i].departLocal);
    out.push(arrive == null || depart == null ? null : depart - arrive);
  }
  let derivedTotal = null;
  if (out.some(v => v == null)) {
    const total = Number(fare.durationMinutes), flying = segments.map(s => Number(s.durationMinutes));
    if (Number.isFinite(total) && flying.every(Number.isFinite)) derivedTotal = total - flying.reduce((a, b) => a + b, 0);
  }
  return { minutes: out, derivedTotal };
}

const stopsOf = fare => Number.isFinite(Number(fare?.stops)) ? Number(fare.stops) : Math.max(0, (fare?.segments?.length || 1) - 1);

// 'ok', 'too-many-stops', 'long-layover' (4-24 h) or 'stopover' (24 h or more).
function check(fare, rule) {
  if (!rule) return 'ok';
  const { minutes, derivedTotal } = connectionMinutes(fare);
  if (minutes.some(v => v != null && v >= STOPOVER_MIN)) return 'stopover';
  if (minutes.some(v => v != null && (v < 0 || v > rule.maxConnectionMin))) return 'long-layover';
  if (derivedTotal != null && derivedTotal > rule.maxConnectionMin * Math.max(1, minutes.length)) return 'long-layover';
  if (stopsOf(fare) > rule.maxStops) return 'too-many-stops';
  return 'ok';
}

// The connecting airport and hours of a stopover itinerary, for later planning (V2).
function stopoverOf(fare) {
  const segments = fare.segments || [], { minutes } = connectionMinutes(fare);
  const i = minutes.findIndex(v => v != null && v >= STOPOVER_MIN);
  return i < 0 ? null : { airport: segments[i]?.to || null, hours: Math.round(minutes[i] / 60),
    price: fare.partyTotalAmount, currency: fare.currency || null, sameTicket: true };
}

// Re-picks a search result's fare under the rule: the cheapest acceptable itinerary, or a direct one
// within directPremiumPct of it. Results without the rule, failed results and results without
// itineraries are returned unchanged.
function applyRule(result, rule) {
  if (!rule || !result?.ok || !Array.isArray(result.itineraries)) return result;
  const usable = result.itineraries.filter(row => row && row.usableFare).sort((a, b) => a.partyTotalAmount - b.partyTotalAmount);
  const rejected = { 'too-many-stops': 0, 'long-layover': 0, stopover: 0 };
  const accepted = [], stopovers = [];
  for (const fare of usable) {
    const verdict = check(fare, rule);
    if (verdict === 'ok') accepted.push(fare);
    else { rejected[verdict]++; if (verdict === 'stopover') stopovers.push(stopoverOf(fare)); }
  }
  let cheapest = accepted[0] || null;
  const direct = accepted.find(fare => stopsOf(fare) === 0);
  if (cheapest && direct && direct !== cheapest && direct.partyTotalAmount * 100 <= cheapest.partyTotalAmount * (100 + rule.directPremiumPct)) cheapest = direct;
  return { ...result, cheapest, layoverRule: { ...rule, rejected, stopoverOpportunities: stopovers.filter(Boolean).slice(0, 3) } };
}

module.exports = { layoverRule, applyRule, _internal: { check, connectionMinutes, localMinutes, stopoverOf, STOPOVER_MIN } };
