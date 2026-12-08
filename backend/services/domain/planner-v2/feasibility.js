'use strict';
// GV-REC-V2-FIX-4: Planner V2 applies the final itinerary guard's own rules (routing/route-feasibility.evaluateTour,
// with its stay tiers in routing/stay-burden.js) before a trip is offered for the live check.
//
// V46 validation (4 December 2026): V2 put Porto>Madrid (C$2,500) and Lisbon>Madrid>Porto (C$3,000) first; both
// passed the live flight check and were then rejected by the guard. V2 chose stay lengths from each city's own
// minimum, while the guard requires 2/3/4 nights by flight distance and duration, and the live check rebuilds each
// stay from the live arrival date, so an overnight arrival removes a night.
//
// Two places, one policy:
//   1. stayRule (planner search): the fewest nights a stop needs, given its inbound and outbound flights, so the
//      search lengthens a stay instead of producing a trip the guard rejects.
//   2. check (complete trips): evaluateTour on the trip as the live check will rebuild it (each stay shortened by
//      its inbound arrival day offset, legs with the assumed connections), so every trip-level rule (stops for the
//      trip length, short-trip rules, time in transit, backtracking, regions) is the guard's.
//
// Flight assumptions before the live check (neither weakens the guard; both follow what the live check will see):
//   - stops: the fare's own stops when known; unknown (Ignav calendar cells carry none) -> 1 for a leg of
//     3,000 km or more (the calendar searched with at most one stop, and the cheapest long-haul offer usually has
//     one), else 0.
//   - duration: the fare's own duration when known with its stops, else the guard's distance estimate.
//   - arrival day: from the departure date, the two airports' time zones and an assumed departure hour
//     (stay-burden.arrivalDayOffset).
const { evaluateTour, diagnose, _internal: rf } = require('../routing/route-feasibility');
const burden = require('../routing/stay-burden');
const { scheduleArrivalOffset } = require('../schedules/schedule-intelligence');

const DAY_MS = 86400000;
const AIRPORT_OVERHEAD_HOURS = 3.5; // route-feasibility.estimateLegTravelHours: door-to-door minus time in the air

function nodeOf(row) {
  const u = row?.unifiedRegistry || row || {};
  return { city: u.displayName || u.city || u.name || null, country: u.country || u.countryName || u.countryCode || null,
    latitude: Number(u.latitude), longitude: Number(u.longitude), timeZone: u.timeZone || null };
}

// assumedLongHaulStops: stops assumed for a leg of 3,000 km or more whose fare has none (default 1; 0 = nonstop).
// arrivalOffsets: false ignores overnight arrivals (benchmark sensitivity only).
// scheduleIndex: optional derived AeroDataBox schedule index; when a covered direct route has every observed flight
// arriving next day (minArrivalDayOffset >= 1), the offset floor incorporates it so destination-local stays stay valid.
function createFeasibility({ originCode, originRow, cities, enabled = true, assumedLongHaulStops = 1, arrivalOffsets = true, scheduleIndex = null, now = Date.now() } = {}) {
  const nodes = new Map();
  if (originRow) nodes.set(originCode, nodeOf(originRow));
  for (const [code, c] of cities || []) nodes.set(code, nodeOf(c.row || c));
  const node = code => nodes.get(code) || null;
  const stats = { checked: 0, accepted: 0, rejected: 0, reasons: {}, scheduleOvernightApplied: 0 };

  // A leg as the live check is expected to see it.
  const legCache = new Map();
  function leg(from, to, fare, date) {
    const schedule = fare?.schedule;
    const timed = Number.isFinite(schedule?.departure) && Number.isFinite(schedule?.arrival) &&
      schedule.arrival > schedule.departure && Number.isInteger(schedule.stops) &&
      Number.isFinite(Date.parse(schedule.arrivalDate)) && schedule.departureDate === date;
    const known = timed || (Number.isFinite(Number(fare?.stops)) && fare?.stops !== null);
    const dur = timed ? (schedule.arrival - schedule.departure) / 60000 :
      (known && Number(fare?.durationMinutes) > 0 ? Number(fare.durationMinutes) : null);
    const timing = timed ? schedule.departure + ':' + schedule.arrival : String(date || '').slice(0, 7);
    const k = from + '>' + to + '|' + (known ? (timed ? schedule.stops : fare.stops) : '?') + '|' + (dur || '') + '|' + timing;
    let x = legCache.get(k);
    if (!x) {
      const a = node(from), b = node(to);
      const distanceKm = a && b ? rf.haversineKm(a, b) : 0;
      const stops = known ? Number(timed ? schedule.stops : fare.stops) : (distanceKm >= burden.LONG.km ? assumedLongHaulStops : 0);
      const travelHours = rf.estimateLegTravelHours({ transfers: stops, durationMinutes: dur }, distanceKm);
      const airborneHours = Math.max(0, travelHours - AIRPORT_OVERHEAD_HOURS);
      const modelOffset = timed ? (Date.parse(schedule.arrivalDate) - Date.parse(date)) / DAY_MS : !arrivalOffsets ? 0 : burden.arrivalDayOffset({ airborneHours, distanceKm, departureDate: date, fromTimeZone: a?.timeZone, toTimeZone: b?.timeZone,
        fromLongitude: a?.longitude, toLongitude: b?.longitude });
      const schedOffset = !timed && arrivalOffsets && scheduleIndex ? scheduleArrivalOffset(from, to, scheduleIndex, { now }) : null;
      const offset = schedOffset != null && schedOffset > modelOffset ? (stats.scheduleOvernightApplied++, schedOffset) : modelOffset;
      x = { distanceKm, stops, stopsAssumed: !known, durationMinutes: dur, travelHours, offset, scheduled: timed, scheduleOvernightApplied: schedOffset != null && schedOffset > modelOffset };
      legCache.set(k, x);
    }
    return x;
  }

  // Scheduled stays start on the inbound local arrival date. Price-only stays still start on the
  // departure date, so the estimated offset is included in their minimum.
  function minNights(prev, city, next, inFare, outFare, inDate, outDate = inDate) {
    const i = leg(prev, city, inFare, inDate), o = leg(city, next, outFare, outFare?.schedule ? outDate : inDate);
    const t = burden.tier(Math.max(i.distanceKm, o.distanceKm), Math.max(i.travelHours, o.travelHours));
    const forUse = Math.ceil((t.minimumUsefulHours + i.travelHours * burden.USABLE_SHARE.inbound + o.travelHours * burden.USABLE_SHARE.outbound) / 24 - 1e-9);
    return (i.scheduled ? 0 : i.offset) + Math.max(t.minimumNights, forUse);
  }

  // The trip as the live check rebuilds it, in the guard's tour shape.
  function liveShape(trip) {
    const legs = trip.legs.map(l => leg(l.from, l.to, l, l.date));
    const stops = trip.stays.map((s, i) => { const n = node(s.city) || {}; return { city: n.city || s.city, country: n.country, latitude: n.latitude, longitude: n.longitude,
      airportCode: s.city, nights: Math.max(0, s.nights - (legs[i].scheduled ? 0 : legs[i].offset)) }; });
    const origin = { ...(node(originCode) || {}), airportCode: originCode };
    return { origin, stops, legs: legs.map(l => ({ mode: 'flight', transfers: l.stops, ...(l.durationMinutes ? { durationMinutes: l.durationMinutes } : {}), distanceKm: l.distanceKm })),
      totalNights: stops.reduce((a, s) => a + s.nights, 0), assumed: legs };
  }

  // -> { ok, reasons, nights (as rebuilt), offsets, assumedStops }. Disabled -> always ok (benchmarks of V46 behaviour).
  function check(trip, track = true) {
    if (!enabled) return { ok: true, reasons: [], skipped: true };
    if (track) stats.checked++;
    const shape = liveShape(trip);
    let reasons = [], diagnostics = null;
    const scheduled = trip.legs.some(l => l.schedule);
    if (trip.legs.some((l, i) => {
      if (!l.schedule) return false;
      const stay = trip.stays[i];
      return !shape.assumed[i].scheduled || l.schedule.arrivalDate !== (stay?.checkIn ?? trip.end) ||
        (stay && Date.parse(trip.legs[i + 1]?.date) - Date.parse(stay.checkIn) !== stay.nights * DAY_MS) ||
        (i > 0 && trip.legs[i - 1].schedule?.arrival >= l.schedule.departure);
    })) {
      reasons.push('schedule-date-or-chronology-mismatch');
    } else if (shape.stops.some(s => !(s.nights > 0))) reasons.push('arrival-leaves-no-night');
    else { const result = evaluateTour(shape, {}); if (scheduled) diagnostics = diagnose(result); reasons = result.accepted ? [] : result.reasons; }
    const ok = reasons.length === 0;
    if (track) {
      if (ok) stats.accepted++;
      else {
        stats.rejected++;
        for (const r of reasons) { const k = String(r).split(':')[0]; stats.reasons[k] = (stats.reasons[k] || 0) + 1; }
      }
    }
    return { ok, reasons, ...(scheduled ? { diagnostics } : {}), nights: shape.stops.map(s => s.nights), offsets: shape.assumed.map(l => l.offset), assumedStops: shape.assumed.map(l => (l.stopsAssumed ? l.stops : null)) };
  }

  const stayRule = enabled ? { minNights } : null;
  return { check, stayRule, leg, minNights, liveShape, stats, enabled };
}

function enabledFor(env = {}) { return String(env.PLANNER_V2_GUARD_FEASIBILITY || 'on').trim().toLowerCase() !== 'off'; }
// PLANNER_V2_ASSUMED_LONGHAUL_STOPS: 0, 1 (default) or 2.
function assumedStopsFor(env = {}) { const n = Number(env.PLANNER_V2_ASSUMED_LONGHAUL_STOPS); return Number.isInteger(n) && n >= 0 && n <= 2 ? n : 1; }

module.exports = { createFeasibility, enabledFor, assumedStopsFor, nodeOf };
