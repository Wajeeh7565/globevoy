'use strict';

// GV-REC-V2-V49 task D: provider-independent schedule normalisation and quality statistics.
//
// Input: movements in the shape produced by a provider adapter (providers/schedules/*), one per flight seen from the
// queried airport. Output: normalised records, codeshare-aware operations and the quality counts the owner's manual
// YYZ sample was described with (records, airports, airlines, countries, complete/incomplete, local-time
// discrepancies, operator/unknown codeshare status, duplicate keys).
//
// Rules:
// - UTC instants are the truth. The provider's local times are kept as given and compared with the wall time computed
//   from the UTC instant and the airport's IANA zone; a difference is flagged, never silently corrected.
// - An airport time zone must be a valid IANA zone. Without one the local times cannot be checked (flagged).
// - A record without an arrival airport or arrival time is kept as incomplete ("missing-arrival"), not dropped.
// - Implausible durations (default under 20 min or over 20 h) are flagged.
// - Carrier roles: IsOperator -> operating, IsCodeshared -> marketing, anything else -> unknown. Never guessed.
// - Codeshare-aware dedupe: records with the same endpoints and the same UTC departure and arrival are one operation.
//   Two explicit operators with different carriers stay two operations. A group without an explicit operator is one
//   operation whose operator is unresolved.
// - Absence: a route not seen in a fully covered window is "not observed", never "does not operate".

const DEFAULTS = { minMinutes: 20, maxMinutes: 20 * 60 };
const runtimeTz = require('../../shared/runtime-tzdata');
const IATA = /^[A-Z]{3}$/;

const zoneFormatters = new Map();
function formatterFor(zone) {
  if (!zoneFormatters.has(zone)) {
    const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    if (zoneFormatters.size < 1000) zoneFormatters.set(zone, formatter);
    return formatter;
  }
  return zoneFormatters.get(zone);
}
function validZone(zone) {
  if (!zone || typeof zone !== 'string') return false;
  try { formatterFor(zone); return true; } catch (_) { return false; }
}

function wall(ms, zone) {
  const f = formatterFor(zone);
  const p = Object.fromEntries(f.formatToParts(ms).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// Local wall time ('YYYY-MM-DDTHH:mm') in an IANA zone -> UTC ms. For a wall time skipped by a DST change, the
// instant one offset later; for a repeated wall time, the first instant.
function localToUtc(local, zone) {
  const target = Date.parse(local + ':00Z');
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const seen = Date.parse(wall(guess, zone) + ':00Z');
    guess += target - seen;
  }
  const earlier = guess - 3600000;
  return Date.parse(wall(earlier, zone) + ':00Z') === target ? earlier : guess;
}

// Provider UTC strings: '2027-01-12 06:00Z', '2027-01-12T06:00Z', ISO with Z or +00:00. Anything else is not UTC.
function parseUtc(value) {
  if (typeof value !== 'string') return NaN;
  const v = value.trim().replace(' ', 'T');
  if (!/(Z|[+-]00:?00)$/.test(v)) return NaN;
  return Date.parse(v);
}

function localCheck(given, utcMs, zone) {
  if (!given || !Number.isFinite(utcMs) || !validZone(zone)) return null;
  const text = String(given).trim().replace(' ', 'T');
  const computed = wall(utcMs, zone);
  if (text.slice(0, 16) !== computed) return 'local-wall-mismatch';
  const parsed = Date.parse(text);
  if (Number.isFinite(parsed) && /[+-]\d{2}:?\d{2}$/.test(text) && parsed !== utcMs) return 'local-offset-mismatch';
  return null;
}

const roleOf = status => status === 'IsOperator' ? 'operating' : status === 'IsCodeshared' ? 'marketing' : 'unknown';

function normalizeMovement(m, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const flags = [];
  const from = m.from?.iata || null, to = m.to?.iata || null;
  const dep = parseUtc(m.departure?.scheduledUtc), arr = parseUtc(m.arrival?.scheduledUtc);
  if (!m.number) flags.push('missing-flight-number');
  if (!IATA.test(from || '')) flags.push('missing-departure-airport');
  if (!Number.isFinite(dep)) flags.push('missing-departure-utc');
  if (!IATA.test(to || '') || !Number.isFinite(arr)) flags.push('missing-arrival');
  for (const [side, zone] of [['departure', m.from?.timeZone], ['arrival', m.to?.timeZone]]) {
    if (side === 'arrival' && !IATA.test(to || '')) continue;
    if (!zone) flags.push(`${side}-timezone-missing`);
    else if (!validZone(zone)) flags.push(`${side}-timezone-invalid`);
  }
  const depLocalFlag = localCheck(m.departure?.scheduledLocal, dep, m.from?.timeZone);
  const arrLocalFlag = localCheck(m.arrival?.scheduledLocal, arr, m.to?.timeZone);
  if (depLocalFlag) flags.push('departure-' + depLocalFlag);
  if (arrLocalFlag) flags.push('arrival-' + arrLocalFlag);
  // GV-REC-V2-V51: a mismatch in a zone whose rules changed after this runtime's tzdata is explained by the runtime,
  // not the provider. The mismatch flag stays (the computed wall time is still wrong); this flag says why.
  if (depLocalFlag && runtimeTz.outdatedFor(m.from?.timeZone, dep, options.versions)) flags.push('departure-local-tzdata-outdated');
  if (arrLocalFlag && runtimeTz.outdatedFor(m.to?.timeZone, arr, options.versions)) flags.push('arrival-local-tzdata-outdated');
  const durationMin = Number.isFinite(dep) && Number.isFinite(arr) ? Math.round((arr - dep) / 60000) : null;
  if (durationMin != null && (durationMin < o.minMinutes || durationMin > o.maxMinutes)) flags.push('implausible-duration');
  if (/cancel/i.test(m.status || '')) flags.push('cancelled');
  if (m.isCargo) flags.push('cargo');
  const carrier = m.airline?.iata || m.airline?.icao || null;
  const complete = Boolean(m.number && IATA.test(from || '') && IATA.test(to || '') && Number.isFinite(dep) && Number.isFinite(arr));
  return {
    key: [from, to, m.number, Number.isFinite(dep) ? new Date(dep).toISOString() : null].join('|'),
    provider: m.provider, queriedAirport: m.queriedAirport, observedSide: m.observedSide,
    from, to, number: m.number || null, carrier, carrierRole: roleOf(m.codeshareStatus),
    departureUtc: Number.isFinite(dep) ? new Date(dep).toISOString() : null,
    arrivalUtc: Number.isFinite(arr) ? new Date(arr).toISOString() : null,
    departureLocal: Number.isFinite(dep) && validZone(m.from?.timeZone) ? wall(dep, m.from.timeZone) : null,
    arrivalLocal: Number.isFinite(arr) && validZone(m.to?.timeZone) ? wall(arr, m.to.timeZone) : null,
    providerDepartureLocal: m.departure?.scheduledLocal || null, providerArrivalLocal: m.arrival?.scheduledLocal || null,
    fromTimeZone: m.from?.timeZone || null, toTimeZone: m.to?.timeZone || null,
    fromCountry: m.from?.countryCode || null, toCountry: m.to?.countryCode || null,
    durationMin, providerUpdatedUtc: m.providerUpdatedUtc || null, complete, flags,
    localTimeBasis: runtimeTz.runtimeRelease(options.versions) || 'unknown'
  };
}

function buildDataset(movements, options = {}) {
  const records = [], seen = new Map();
  let exactDuplicates = 0, cargoExcluded = 0;
  for (const m of movements) {
    const r = normalizeMovement(m, options);
    if (r.flags.includes('cargo')) { cargoExcluded++; continue; }
    if (r.complete && seen.has(r.key)) {
      exactDuplicates++;
      const prior = seen.get(r.key);
      if (String(r.providerUpdatedUtc || '') > String(prior.providerUpdatedUtc || '')) records[records.indexOf(prior)] = r, seen.set(r.key, r);
      continue;
    }
    if (r.complete) seen.set(r.key, r);
    records.push(r);
  }
  // Codeshare-aware operations from complete, non-cancelled records.
  const groups = new Map();
  for (const r of records) {
    if (!r.complete || r.flags.includes('cancelled')) continue;
    const g = [r.from, r.to, r.departureUtc, r.arrivalUtc].join('|');
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  const operations = [];
  for (const [g, list] of groups) {
    const operators = [...new Set(list.filter(r => r.carrierRole === 'operating').map(r => r.carrier || r.number))];
    const base = { from: list[0].from, to: list[0].to, departureUtc: list[0].departureUtc, arrivalUtc: list[0].arrivalUtc,
      departureLocal: list[0].departureLocal, arrivalLocal: list[0].arrivalLocal, durationMin: list[0].durationMin,
      listings: list.map(r => ({ number: r.number, carrier: r.carrier, role: r.carrierRole })) };
    if (operators.length) for (const op of operators) operations.push({ ...base, groupKey: g, operator: op, operatorResolved: true });
    else operations.push({ ...base, groupKey: g, operator: null, operatorResolved: false });
  }
  return { records, operations, stats: stats(records, operations, { exactDuplicates, cargoExcluded }) };
}

function stats(records, operations, extra) {
  const connected = new Set(), countries = new Set(), airlines = new Set();
  for (const r of records) {
    const other = r.observedSide === 'arrival' ? r.from : r.to;
    const country = r.observedSide === 'arrival' ? r.fromCountry : r.toCountry;
    if (other) connected.add(other);
    if (country) countries.add(country);
    if (r.carrier) airlines.add(r.carrier);
  }
  const count = f => records.filter(f).length;
  return {
    records: records.length, connectedAirports: connected.size, airlineIdentities: airlines.size, countries: countries.size,
    completeRecords: count(r => r.complete), incompleteRecords: count(r => !r.complete),
    localTimeDiscrepancies: count(r => r.flags.some(f => /local-(wall|offset)-mismatch/.test(f))),
    localTimeDiscrepanciesFromOutdatedTzdata: count(r => r.flags.some(f => /local-tzdata-outdated/.test(f))),
    timezoneProblems: count(r => r.flags.some(f => /timezone-(missing|invalid)/.test(f))),
    missingArrival: count(r => r.flags.includes('missing-arrival')), implausibleDuration: count(r => r.flags.includes('implausible-duration')),
    cancelled: count(r => r.flags.includes('cancelled')),
    explicitOperator: count(r => r.carrierRole === 'operating'), marketing: count(r => r.carrierRole === 'marketing'), unknownCodeshare: count(r => r.carrierRole === 'unknown'),
    exactDuplicateKeys: extra.exactDuplicates, cargoExcluded: extra.cargoExcluded,
    operations: operations.length, operationsWithOperator: operations.filter(o => o.operatorResolved).length
  };
}

// What the data can say about a route on a local date. `windows` are collected windows with status; an airport-day is
// fully covered only when every planned window for it succeeded.
function routeEvidence({ from, to, localDate, operations, windows }) {
  const observed = operations.some(o => o.from === from && o.to === to && String(o.departureLocal || '').slice(0, 10) === localDate);
  if (observed) return 'observed';
  const day = windows.filter(w => w.airport === from && w.localDate === localDate);
  if (day.length && day.every(w => w.status === 'ok')) return 'not-observed-in-covered-windows';
  return 'not-covered';
}

module.exports = { DEFAULTS, validZone, wall, localToUtc, parseUtc, normalizeMovement, buildDataset, routeEvidence, roleOf };
