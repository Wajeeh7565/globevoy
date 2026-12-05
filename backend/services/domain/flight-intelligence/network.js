'use strict';

const DAY = 86400000, MINUTE = 60000;
const date = ms => new Date(ms).toISOString().slice(0, 10);
const shift = (d, days) => date(Date.parse(d + 'T00:00Z') + days * DAY);
const isoDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && date(Date.parse(d)) === d;
const tuple = (...parts) => parts.join('|');

function localClock(zone) {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  return ms => {
    const p = Object.fromEntries(format.formatToParts(ms).map(({ type, value }) => [type, value]));
    return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute;
  };
}

function localInstant(clock, d, t) {
  const wall = d + 'T' + t;
  const utc = Date.parse(wall + 'Z');
  if (!Number.isFinite(utc) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new Error('Invalid local time: ' + wall);
  const offsets = new Set([-DAY, 0, DAY].map(delta => Date.parse(clock(utc + delta) + 'Z') - utc - delta));
  const matches = [...offsets].map(offset => utc - offset).filter(ms => clock(ms) === wall);
  if (matches.length !== 1) throw new Error('Ambiguous or nonexistent local time: ' + wall);
  return matches[0];
}

function scheduleInstant(clock, day, time, absolute) {
  if (absolute == null) return localInstant(clock, day, time);
  if (typeof absolute !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(absolute)) throw new Error('Schedule timestamp needs an offset');
  const ms = Date.parse(absolute);
  if (!Number.isFinite(ms) || clock(ms) !== day + 'T' + time) throw new Error('UTC and local schedule disagree');
  return ms;
}

function distanceKm(a, b) {
  if (![a.latitude, a.longitude, b.latitude, b.longitude].every(Number.isFinite)) return null;
  const rad = n => n * Math.PI / 180;
  const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return Math.round(12742 * Math.asin(Math.sqrt(Math.min(1, h))));
}

function createNetwork({ airports, sources, evidence, from, to, asOf, coverage = [], synthetic = false }) {
  if (!isoDate(from) || !isoDate(to) || !Number.isFinite(Date.parse(asOf)) ||
      from > to || Date.parse(to) - Date.parse(from) > 366 * DAY) throw new Error('Invalid graph window or snapshot time');
  const manifest = new Map(sources.map(s => [s.id, s]));
  const dated = s => isoDate(s.observedOn) && s.observedOn <= date(Date.parse(asOf));
  const locations = new Map();
  for (const a of airports) {
    if (!/^[A-Z]{3}$/.test(a.code) || locations.has(a.code) || !a.city) throw new Error('Invalid airport: ' + a.code);
    const timezoneClock = localClock(a.timezone);
    const overrides = (a.offsetOverrides || []).map(o => {
      const start = Date.parse(o.fromUtc), end = Date.parse(o.untilUtc);
      const source = manifest.get(o.source);
      if (!source || !dated(source) ||
          typeof source.url !== 'string' || !source.confidence ||
          !o.fromUtc?.endsWith('Z') || !o.untilUtc?.endsWith('Z') ||
          !(start < end) || !Number.isInteger(o.offsetMinutes) || Math.abs(o.offsetMinutes) > 14 * 60) {
        throw new Error('Invalid sourced time-zone override for ' + a.code);
      }
      return { start, end, offsetMinutes: o.offsetMinutes };
    }).sort((x, y) => x.start - y.start);
    if (overrides.some((o, i) => i && o.start < overrides[i - 1].end)) {
      throw new Error('Overlapping time-zone overrides for ' + a.code);
    }
    const clock = overrides.length ? ms => {
      const current = overrides.find(o => o.start <= ms && ms < o.end);
      return current ? new Date(ms + current.offsetMinutes * MINUTE).toISOString().slice(0, 16) : timezoneClock(ms);
    } : timezoneClock;
    locations.set(a.code, { ...a, clock });
  }
  for (const c of coverage) {
    const source = manifest.get(c.source);
    if (!source || !dated(source) ||
        !locations.has(c.from) || !locations.has(c.to) || c.from === c.to ||
        !isoDate(c.start) || !isoDate(c.end) || c.start > c.end || typeof c.complete !== 'boolean') {
      throw new Error('Invalid directional coverage record');
    }
  }
  const scheduled = new Map(), other = [];
  for (const row of evidence) {
    const source = manifest.get(row.source), a = locations.get(row.from), b = locations.get(row.to);
    const observationUnknown = source?.observationUnknown === true && source.observedOn === null &&
      source.confidence === 'owner-authorized-capture-partial' && ['published', 'provider-timed'].includes(row.kind) &&
      row.departureTimestamp != null && row.arrivalTimestamp != null;
    if (!source || !a || !b || a.code === b.code || !(dated(source) || observationUnknown) ||
        typeof source.url !== 'string' || !source.confidence)
      throw new Error('Invalid provenance or endpoints for ' + row.source);
    if (row.kind === 'synthetic' ? !synthetic : synthetic) throw new Error('Synthetic and real evidence require separate graphs');
    if (!['published', 'synthetic', 'provider-timed'].includes(row.kind)) {
      if (!['operated', 'prediction', 'fare-itinerary', 'published-route'].includes(row.kind)) throw new Error('Unknown evidence class');
      other.push({ ...row, provenance: source });
      continue;
    }
    if ((!row.operator && row.kind !== 'provider-timed') || !row.number || !isoDate(row.start) || !isoDate(row.end) || row.start > row.end ||
        !Array.isArray(row.days) || !row.days.length || !row.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6) ||
        ![-1, 0, 1, 2].includes(row.arrivalDayOffset) || (row.stops != null && row.stops !== 0) ||
        (row.seats != null && (!Number.isInteger(row.seats) || row.seats <= 0)) ||
        ((row.departureTimestamp != null || row.arrivalTimestamp != null) && row.start !== row.end))
      throw new Error('Incomplete or invalid nonstop operating flight');
    const start = row.start > from ? row.start : from, end = row.end < to ? row.end : to;
    for (let d = start; d <= end; d = shift(d, 1)) {
      if (!row.days.includes(new Date(d + 'T00:00Z').getUTCDay())) continue;
      const arrivalDate = shift(d, row.arrivalDayOffset);
      const departure = scheduleInstant(a.clock, d, row.depart, row.departureTimestamp);
      const arrival = scheduleInstant(b.clock, arrivalDate, row.arrive, row.arrivalTimestamp);
      if (arrival <= departure || arrival - departure > DAY) throw new Error('Invalid block time for ' + row.number);
      const key = tuple(a.code, b.code, row.operator, row.number, d);
      const existing = scheduled.get(key), marketing = [...(row.marketing || [])];
      if (existing && (existing.departure !== departure || existing.arrival !== arrival)) {
        throw new Error('Conflicting schedule for ' + key + '; resolve revisions before ingestion');
      }
      if (existing) {
        existing.marketing = [...new Set([...existing.marketing, ...marketing])];
        existing.provenance = [...new Set([...existing.provenance, source])];
        if (existing.aircraft !== (row.aircraft ?? null)) existing.aircraft = null;
        if (existing.seats !== (row.seats ?? null)) existing.seats = null;
        continue;
      }
      scheduled.set(key, { key, kind: row.kind, from: a.code, to: b.code, fromCity: a.city, toCity: b.city,
        operator: row.operator ?? null, number: row.number, marketing, departureDate: d, arrivalDate,
        providerUpdatedAt: row.providerUpdatedAt ?? null, clockFlags: row.clockFlags ?? [],
        departureLocal: d + 'T' + row.depart, arrivalLocal: arrivalDate + 'T' + row.arrive,
        departure, arrival, minutes: (arrival - departure) / MINUTE, distanceKm: distanceKm(a, b),
        aircraft: row.aircraft ?? null, seats: row.seats ?? null, stops: 0, provenance: [source] });
    }
  }
  const flights = [...scheduled.values()].sort((a, b) => a.departure - b.departure || a.key.localeCompare(b.key));
  const outbound = new Map();
  for (const f of flights) {
    const key = tuple(f.from, f.departureDate);
    if (!outbound.has(key)) outbound.set(key, []);
    outbound.get(key).push(f);
  }
  function journeys(originCity, departureDate, { minConnect = 120, maxConnect = 300, maxMinutes = 1080, maxStops = 1,
    includeUnconfirmed = false } = {}) {
    const alternatives = [];
    for (const a of locations.values()) {
      if (a.city !== originCity) continue;
      for (const first of outbound.get(tuple(a.code, departureDate)) || []) {
        if (!includeUnconfirmed && first.kind === 'provider-timed') continue;
        if (first.minutes <= maxMinutes) alternatives.push([first]);
        if (maxStops < 1 || first.minutes > maxMinutes || first.toCity === originCity) continue;
        for (const d of [first.arrivalDate, shift(first.arrivalDate, 1)]) {
          for (const second of outbound.get(tuple(first.to, d)) || []) {
            if (!includeUnconfirmed && second.kind === 'provider-timed') continue;
            const wait = (second.departure - first.arrival) / MINUTE;
            if (wait >= minConnect && wait <= maxConnect && second.toCity !== originCity &&
                second.toCity !== first.toCity && second.arrival - first.departure <= maxMinutes * MINUTE) alternatives.push([first, second]);
          }
        }
      }
    }
    return alternatives.filter(legs => legs.at(-1).toCity !== originCity).map(legs => ({
      from: originCity, to: legs.at(-1).toCity, departureDate, arrivalDate: legs.at(-1).arrivalDate,
      departure: legs[0].departure, arrival: legs.at(-1).arrival, minutes: (legs.at(-1).arrival - legs[0].departure) / MINUTE,
      stops: legs.length - 1, evidence: legs[0].kind, transfer: legs.length > 1 ? 'same-airport-unverified-ticketing' : null, legs,
    }));
  }

  function routeStats(a, b, start = from, end = to) {
    if (!isoDate(start) || !isoDate(end) || start < from || end > to || start > end) throw new Error('Invalid statistics window');
    const rows = flights.filter(f => f.from === a && f.to === b && f.departureDate >= start && f.departureDate <= end);
    const countsByDay = new Map();
    for (const row of rows) countsByDay.set(row.departureDate, (countsByDay.get(row.departureDate) || 0) + 1);
    const covered = coverage.filter(c => c.from === a && c.to === b && c.complete && manifest.has(c.source));
    const daily = {}, weekly = {}, months = {};
    for (let d = start; d <= end; d = shift(d, 1)) {
      const mon = shift(d, -((new Date(d + 'T00:00Z').getUTCDay() + 6) % 7));
      const bucket = weekly[mon] ||= { documented: 0, complete: true, daysInWindow: 0 };
      const count = countsByDay.get(d) || 0;
      const complete = covered.some(c => c.start <= d && c.end >= d);
      daily[d] = { documented: count || (complete ? 0 : null), complete };
      bucket.documented += count;
      bucket.complete &&= complete;
      bucket.daysInWindow++;
      const m = months[d.slice(0, 7)] ||= { documented: 0, complete: true };
      m.documented += count;
      m.complete &&= complete;
    }
    for (const bucket of [...Object.values(weekly), ...Object.values(months)]) {
      if (!bucket.complete && bucket.documented === 0) bucket.documented = null;
    }
    const complete = Object.values(daily).every(x => x.complete);
    const documentedSeats = rows.length && rows.every(f => f.seats != null) ? rows.reduce((sum, f) => sum + f.seats, 0) : null;
    return { from: a, to: b, daily, weekly, months, complete, scheduleCount: rows.length || (complete ? 0 : null),
      documentedSeats, completeSeats: complete ? documentedSeats ?? (rows.length === 0 ? 0 : null) : null,
      operatingAirlines: rows.some(f => f.operator) ? [...new Set(rows.map(f => f.operator).filter(Boolean))].sort() : null,
      confirmedOperatingInstances: rows.filter(f => f.kind === 'published' && f.operator).length,
      unknownOperatorRecords: rows.filter(f => !f.operator).length,
      observedWeekdays: rows.length ? [...new Set(rows.map(f => new Date(f.departureDate + 'T00:00Z').getUTCDay()))].sort() : null,
      blockMinutes: rows.length ? { min: Math.min(...rows.map(f => f.minutes)), max: Math.max(...rows.map(f => f.minutes)) } : null };
  }
  return { from, to, asOf, locations, flights, other, journeys, routeStats };
}

module.exports = { createNetwork, shift, isoDate, distanceKm };
