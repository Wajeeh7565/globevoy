'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createNetwork, isoDate } = require('../../../backend/services/domain/flight-intelligence/network');
const utc = value => typeof value === 'string' && /(?:Z|[+-]00:00)$/.test(value) ? Date.parse(value) : NaN;
const DAY = 86400000;
const IATA = /^[A-Z]{3}$/;

function clock(ms, zone) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(ms).map(x => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute;
}

function normalize(packet) {
  assert.equal(packet.schema, 'gv-adb-offline-v1');
  assert.equal(packet.authorizedOffline, true);
  assert.ok(Number.isFinite(utc(packet.asOf)) && isoDate(packet.from) && isoDate(packet.to) && packet.from <= packet.to);
  const airports = new Map();
  for (const a of packet.airports) {
    assert.ok(IATA.test(a.code) && a.timezone && a.city && a.identitySource && !airports.has(a.code), 'An airport needs one verified primary city/market');
    assert.ok(a.code !== 'YYZ' || a.city === 'YTO', 'YYZ belongs to the Toronto market; use a separate gateway link for Niagara Falls');
    clock(utc(packet.asOf), a.timezone);
    airports.set(a.code, a);
  }
  const rows = new Map(), rejected = {}, counts = { records: 0, clockCorrections: 0, marketingOnly: 0, conflicts: 0,
    unrecordedCaptureTimes: 0, repeatedIdentityRecords: 0 };
  const reject = key => { rejected[key] = 1 + (rejected[key] || 0); };
  for (const { response, airport, windowStartUtc, windowEndUtc, fetchedAt } of packet.captures) {
    const fetchTime = utc(fetchedAt);
    if (fetchedAt === null && packet.allowUnrecordedCaptureTime === true) counts.unrecordedCaptureTimes++;
    else assert.ok(Number.isFinite(fetchTime) && fetchTime <= utc(packet.asOf));
    const list = Array.isArray(response) ? response : response?.departures;
    assert.ok(Array.isArray(list), 'Supply a departure response or a flight-number response array');
    if (airport) assert.ok(airports.has(airport) && utc(windowStartUtc) < utc(windowEndUtc), 'Supply the airport and requested UTC interval');
    for (const raw of list) {
      counts.records++;
      if (raw.isCargo !== false || /cancel|divert/i.test(raw.status || '')) { reject('non-passenger-or-unusable-status'); continue; }
      const from = raw.departure?.airport?.iata || airport, to = raw.arrival?.airport?.iata;
      const a = airports.get(from), b = airports.get(to);
      if (!a || !b || from === to || (airport && from !== airport)) { reject('unresolved-or-unexpected-endpoint'); continue; }
      const dep = raw.departure.scheduledTime || {}, arr = raw.arrival.scheduledTime || {};
      const d = utc(dep.utc), e = utc(arr.utc);
      if (!Number.isFinite(d) || !Number.isFinite(e)) { reject('missing-or-invalid-utc-instant'); continue; }
      if (!(e > d && e - d <= DAY)) { reject('invalid-block-duration'); continue; }
      if (airport && !(utc(windowStartUtc) <= d && d < utc(windowEndUtc))) { reject('outside-requested-window'); continue; }
      const start = clock(d, a.timezone), end = clock(e, b.timezone), date = start.slice(0, 10);
      if (date < packet.from || date > packet.to) { reject('outside-travel-window'); continue; }
      const number = String(raw.number || '').replace(/\s/g, '').toUpperCase();
      if (!/^[A-Z0-9]{2,10}$/.test(number)) { reject('missing-flight-identity'); continue; }
      const carrier = /^[A-Z0-9]{2}$/.test(raw.airline?.iata) ? raw.airline.iata : null;
      if (raw.codeshareStatus === 'IsCodeshared') { counts.marketingOnly++; continue; }
      const operator = raw.codeshareStatus === 'IsOperator' ? carrier : null;
      const updated = utc(raw.lastUpdatedUtc);
      if (Number.isFinite(updated) && updated > Math.min(utc(packet.asOf), Number.isFinite(fetchTime) ? fetchTime : Infinity)) {
        reject('future-provider-revision'); continue;
      }
      const clockFlags = [];
      for (const [name, given, value, wall] of [['departure', dep.local, d, start], ['arrival', arr.local, e, end]]) {
        if (given && (Date.parse(given) !== value || given.replace(' ', 'T').slice(0, 16) !== wall)) clockFlags.push(name);
      }
      const key = [from, to, number, date].join('|');
      const row = { from, to, kind: operator ? 'published' : 'provider-timed', source: 'adb-owner',
        operator, number, start: date, end: date, days: [new Date(date + 'T00:00Z').getUTCDay()],
        depart: start.slice(11), arrive: end.slice(11), departureTimestamp: new Date(d).toISOString(),
        arrivalTimestamp: new Date(e).toISOString(), arrivalDayOffset: (Date.parse(end.slice(0, 10)) - Date.parse(date)) / DAY,
        stops: 0, reportedAirline: carrier, captureTime: Number.isFinite(fetchTime) ? new Date(fetchTime).toISOString() : null,
        providerUpdatedAt: Number.isFinite(updated) ? new Date(updated).toISOString() : null, clockFlags };
      if (![-1, 0, 1, 2].includes(row.arrivalDayOffset)) { reject('unsupported-local-day-offset'); continue; }
      const prior = rows.get(key);
      if (prior) counts.repeatedIdentityRecords++;
      const revision = Number.isFinite(updated) ? updated : -Infinity;
      if (prior && prior.revision > revision) continue;
      if (prior && prior.revision === revision) {
        const different = prior.row.departureTimestamp !== row.departureTimestamp || prior.row.arrivalTimestamp !== row.arrivalTimestamp;
        if (different && !prior.conflicted) { prior.conflicted = true; counts.conflicts++; }
        if (prior.conflicted || prior.row.operator || !row.operator) continue;
      }
      rows.set(key, { row, revision, conflicted: false });
    }
  }
  const evidence = [...rows.values()].filter(r => !r.conflicted).map(x => x.row);
  counts.clockCorrections = evidence.filter(r => r.clockFlags.length).length;
  const schedule = { from: packet.from, to: packet.to, asOf: packet.asOf, airports: [...airports.values()],
    sources: [{ id: 'adb-owner', observedOn: counts.unrecordedCaptureTimes ? null : packet.captures
      .map(c => c.fetchedAt.slice(0, 10)).sort().at(-1) ?? null, observationUnknown: counts.unrecordedCaptureTimes > 0,
      url: 'https://doc.aerodatabox.com/',
      confidence: 'owner-authorized-capture-partial' }], evidence };
  const graph = createNetwork(schedule);
  const directions = new Map();
  for (const f of graph.flights) {
    const key = f.from + '>' + f.to;
    if (!directions.has(key)) directions.set(key, [f.from, f.to]);
  }
  const routeSamples = [...directions.values()].map(([from, to]) => {
    const { daily, operatingAirlines, unknownOperatorRecords, confirmedOperatingInstances, months } = graph.routeStats(from, to);
    return { from, to, documentedDays: Object.entries(daily).filter(([, row]) => row.documented > 0).map(([day]) => day),
      operatingAirlines, unknownOperatorRecords, confirmedOperatingInstances,
      observedMonths: Object.entries(months).filter(([, row]) => row.documented > 0).map(([month]) => month),
      weeklyFrequency: null, seasonalService: null };
  });
  return { schedule, graph, counts, rejected, routeSamples };
}

if (require.main === module) {
  const [, , path] = process.argv;
  if (!path) throw new Error('Usage: node owner-schedule.cjs <authorized local packet>');
  const result = normalize(JSON.parse(readFileSync(path, 'utf8')));
  console.log(JSON.stringify({ schedule: result.schedule, counts: result.counts, rejected: result.rejected,
    routeSamples: result.routeSamples }, null, 2));
}
module.exports = { normalize };
