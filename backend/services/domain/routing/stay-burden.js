'use strict';
// GV-REC-V2-FIX-4: one stay-burden policy for discovery (Planner V2) and the final itinerary guard
// (route-feasibility.evaluateTour). Before FIX-4 the guard held these thresholds alone, and V2 chose stay lengths from
// each city's own minimum, so V2 proposed multi-city trips the guard then rejected after the live flight check
// (V46 validation, 4 December 2026). The thresholds are unchanged; they are only shared.
//
// Stop tiers, from the longer of the flights into and out of a stop (distance or door-to-door hours):
//   ultra-long-haul  >= 6,500 km or >= 13 h   at least 4 nights and 56 usable hours
//   long-haul        >= 3,000 km or >= 8.5 h  at least 3 nights and 44 usable hours
//   otherwise                                 at least 2 nights and 30 usable hours
// Usable hours = nights x 24 - 58% of the inbound journey - 42% of the outbound journey.
//
// Arrival day offset: how many calendar days after its departure date a flight lands, in the destination's local
// time. The live check rebuilds each stay from the live arrival date (generated-tour), so an overnight arrival
// removes a night from that stop. Departure times are not known before the live check; a long flight (>= 3,000 km) is
// assumed to leave at 17:00 local and a shorter one at 09:00 (typical eastbound transatlantic flights leave in the
// evening and land the next morning).

const ULTRA = Object.freeze({ km: 6500, hours: 13, nights: 4, usefulHours: 56 });
const LONG = Object.freeze({ km: 3000, hours: 8.5, nights: 3, usefulHours: 44 });
const SHORT = Object.freeze({ nights: 2, usefulHours: 30 });
const USABLE_SHARE = Object.freeze({ inbound: 0.58, outbound: 0.42 });
const DEPARTURE_HOUR = Object.freeze({ long: 17, short: 9 });

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

function tier(maxDistanceKm, maxTravelHours) {
  const km = num(maxDistanceKm), h = num(maxTravelHours);
  const ultraLongHaul = km >= ULTRA.km || h >= ULTRA.hours;
  const longHaul = ultraLongHaul || km >= LONG.km || h >= LONG.hours;
  const t = ultraLongHaul ? ULTRA : longHaul ? LONG : SHORT;
  return { ultraLongHaul, longHaul, minimumNights: t.nights, minimumUsefulHours: t.usefulHours };
}

function usableHours(nights, inboundHours, outboundHours) {
  return Math.max(0, num(nights) * 24 - num(inboundHours) * USABLE_SHARE.inbound - num(outboundHours) * USABLE_SHARE.outbound);
}

// One stop: does `nights` meet the tier of its inbound and outbound journeys? Same figures as the guard.
function stopRequirement({ nights, inboundKm, outboundKm, inboundHours, outboundHours }) {
  const t = tier(Math.max(num(inboundKm), num(outboundKm)), Math.max(num(inboundHours), num(outboundHours)));
  const usable = usableHours(nights, inboundHours, outboundHours);
  const reasons = [];
  if (num(nights) < t.minimumNights) reasons.push('insufficient-nights-for-travel-burden');
  if (usable < t.minimumUsefulHours) reasons.push('insufficient-usable-destination-time');
  return { ...t, usableHours: usable, ok: reasons.length === 0, reasons };
}

// UTC offset in hours of an IANA zone on a day (null when the zone is unknown).
const offsetCache = new Map();
const zoneFormatters = new Map();
function utcOffsetHours(timeZone, isoDay) {
  if (!timeZone) return null;
  const k = timeZone + '|' + String(isoDay || '').slice(0, 10);
  if (offsetCache.has(k)) return offsetCache.get(k);
  let out = null;
  try {
    const at = new Date((String(isoDay || '').slice(0, 10) || '2026-01-15') + 'T12:00:00Z');
    let formatter = zoneFormatters.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
        day: '2-digit', hour: '2-digit', minute: '2-digit' });
      if (zoneFormatters.size < 128) zoneFormatters.set(timeZone, formatter);
    }
    const parts = Object.fromEntries(formatter.formatToParts(at).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
    const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    out = Math.round((local - at.getTime()) / 60000) / 60;
  } catch (_) { out = null; }
  offsetCache.set(k, out);
  return out;
}

// Calendar days between a flight's departure date and its local arrival date (0 = same day). `airborneHours` is the
// flight time including connections, not the door-to-door burden. Unknown zones fall back to longitude / 15.
function arrivalDayOffset({ airborneHours, distanceKm, departureDate, fromTimeZone, toTimeZone, fromLongitude, toLongitude, departureHour = null }) {
  const h = Math.max(0, num(airborneHours));
  if (!h) return 0;
  const a = utcOffsetHours(fromTimeZone, departureDate), b = utcOffsetHours(toTimeZone, departureDate);
  const shift = a != null && b != null ? b - a
    : (Number.isFinite(Number(fromLongitude)) && Number.isFinite(Number(toLongitude)) ? (Number(toLongitude) - Number(fromLongitude)) / 15 : 0);
  const dep = departureHour != null ? num(departureHour) : (num(distanceKm) >= LONG.km ? DEPARTURE_HOUR.long : DEPARTURE_HOUR.short);
  return Math.max(0, Math.floor((dep + h + shift) / 24));
}

module.exports = { tier, usableHours, stopRequirement, arrivalDayOffset, utcOffsetHours, ULTRA, LONG, SHORT, USABLE_SHARE, DEPARTURE_HOUR };
