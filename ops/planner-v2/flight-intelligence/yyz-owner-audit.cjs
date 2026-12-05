'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { gunzipSync } = require('node:zlib');
const { normalize } = require('./owner-schedule.cjs');
const winter = require('./winter-schedule.cjs');
const { createNetwork, shift } = require('../../../backend/services/domain/flight-intelligence/network');
const { catalogue } = require('../../../backend/services/domain/planner-v2/city-catalogue');
const { interestProfile, interestMatch } = require('../../../backend/services/domain/flight-intelligence/experience');
const { evidence } = require('./regional-pilot.cjs');
const { records } = require('../../../backend/data/unified-city-registry-1000.json');
const { groups } = require('../../../backend/data/airport-metro-groups-683h.json');
const DAY = '2027-01-12', MS_DAY = 86400000;
const windows = [
  ['0000-0800', '2027-01-12T05:00Z', '2027-01-12T13:00Z', 51, '9513d63da3a146737a2db4daa4329f29a77bea132603749e44affd2889a9e745'],
  ['0800-2000', '2027-01-12T13:00Z', '2027-01-13T01:00Z', 302, '07fa7bab66ec5bb684a29c9adad3bc5c87bd99f20ab2b6284f11af1c8ce2f215'],
  ['2000-2400', '2027-01-13T01:00Z', '2027-01-13T05:00Z', 73, '0f6b7f3db89dcf760c4f5966acc1cf647c32d31b1c881a4d332e2b6547706cfa'],
];
const hash = body => createHash('sha256').update(body).digest('hex');
const count = values => values.reduce((out, key) => (out[key] = 1 + (out[key] || 0), out), {});
const iata = /^[A-Z]{3}$/;

function validateSampleClockData() {
  const reference = new Date(DAY + 'T12:00:00Z');
  // These offsets for the sample date are covered by IANA tzdb 2026b through 2026e.
  // Check behavior because some runtimes load different ICU data than their reported version.
  for (const [timeZone, hour] of [['America/Winnipeg', '07'], ['America/Edmonton', '06'], ['America/Vancouver', '05']]) {
    const clock = new Intl.DateTimeFormat('en-CA', { timeZone, hour: '2-digit', hourCycle: 'h23' });
    assert.equal(clock.format(reference), hour, 'The owner sample requires current IANA time-zone rules (' + timeZone + ', try tzdb 2026e or newer)');
  }
}

function airportIdentity(code, observations, registry = records, metro = groups) {
  const countries = new Set(observations.map(a => a.countryCode?.toUpperCase()).filter(Boolean));
  const zones = new Set(observations.map(a => a.timeZone).filter(Boolean));
  if (countries.size !== 1 || zones.size !== 1) return { code, status: 'inconsistent-or-missing-airport-metadata' };
  const [country] = countries, [providerZone] = zones;
  const known = registry.filter(r => r.countryCode === country && !r.origin?.requiresGatewayTransfer &&
    r.validation?.staticAirportValidated && (r.origin?.airportCodes?.includes(code) ||
      metro[r.origin?.providerLocationCode]?.some(a => a.code === code && a.countryCode === country)));
  const metroCode = r => r.origin.providerLocationCode;
  const associated = known.filter(r => metro[metroCode(r)]?.some(a => a.code === code && a.countryCode === country) ||
    metroCode(r) === code && r.origin.preferredAirportCode === code);
  const selected = known.length === 1 ? known[0] : associated.length === 1 ? associated[0] : null;
  if (!selected) return { code, status: known.length ? 'ambiguous-market' : 'airport-only' };
  const timezone = selected.timeZone;
  try {
    const fmt = zone => new Intl.DateTimeFormat('en-CA', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' });
    if (!timezone || [DAY + 'T12:00Z', shift(DAY, 1) + 'T12:00Z'].some(d =>
      fmt(timezone).format(new Date(d)) !== fmt(providerZone).format(new Date(d)))) {
      return { code, status: 'market-airport-zone-conflict' };
    }
  } catch {
    return { code, status: 'invalid-time-zone' };
  }
  if (!iata.test(metroCode(selected))) return { code, status: 'unresolved-market-code' };
  return { code, status: 'mapped', city: metroCode(selected), cityId: selected.cityId, timezone,
    identitySource: 'unified registry physical airport or confirmed metro-group association' };
}

function fareInventory(file, routes, publicGraph) {
  if (!file) return null;
  const bytes = readFileSync(file);
  const data = JSON.parse(bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes);
  const cache = Array.isArray(data) ? data[0] : data;
  const cutoff = cache.now ?? Date.parse(cache.takenAt);
  assert.ok(Number.isFinite(cutoff));
  const base = Array.isArray(data) ? [...cache.root, ...cache.partitions, ...cache.calendar] : Object.values(cache.partitions).flat();
  const fresh = r => Number.isFinite(r.priceUsd) && r.priceUsd > 0 && !r.dateEstimated && !r.mirrored && !r.stale &&
    r.freshness !== 'stale' && r.observedAtKnown !== false && Date.parse(r.observedAt) <= cutoff &&
    Date.parse(r.observedAt) >= cutoff - 3 * MS_DAY && (r.expiresAt == null || Date.parse(r.expiresAt) > cutoff);
  const rows = [...base, ...Object.values(cache.dates || {}).flat()].filter(fresh);
  const market = code => code === 'YYZ' || code === 'YTZ' ? 'YTO' : code;
  return { fareCutoff: new Date(cutoff).toISOString(), fareSnapshotSha256: hash(bytes),
    comparisonEligible: false, reason: 'Schedule capture timestamp unknown, preflight only',
    matches: routes.flatMap(r => {
      const outbound = rows.filter(f => market(f.origin) === 'YTO' && f.destination === r.city && f.departureDate === DAY);
      if (!outbound.length) return [];
      const exact = outbound.filter(f => f.providerOrigin === 'YYZ' && f.providerDestination === r.airport &&
        f.scope === 'airport');
      const returns = rows.filter(f => f.origin === r.city && market(f.destination) === 'YTO' &&
        f.departureDate >= shift(DAY, 3) && f.departureDate <= shift(DAY, 13));
      const publicReturnDays = new Set(publicGraph.flights.filter(f => f.fromCity === r.city && f.toCity === 'YTO' &&
        f.departureDate >= shift(DAY, 3) && f.departureDate <= shift(DAY, 13)).map(f => f.departureDate));
      return [{ airport: r.airport, city: r.city, outboundMarketPriors: outbound.length, exactAirportPriors: exact.length,
        possibleReturnFareDates: [...new Set(returns.map(f => f.departureDate))].sort(),
        publicReturnDays: [...publicReturnDays].sort() }];
    }) };
}

function readOwnerSample(folder, asOf) {
  validateSampleClockData();
  const captures = windows.map(([window, windowStartUtc, windowEndUtc, expected, sha256]) => {
    const file = 'yyz_' + DAY + '_' + window + '.json', body = readFileSync(join(folder, file));
    assert.equal(hash(body), sha256, file + ' byte identity');
    const response = JSON.parse(body);
    assert.equal(response.departures.length, expected, file + ' count');
    return { airport: 'YYZ', windowStartUtc, windowEndUtc, fetchedAt: null, response,
      summary: { window, windowStartUtc, windowEndUtc, records: expected, sha256 } };
  });
  const raw = captures.flatMap(c => c.response.departures), airportRows = new Map();
  const timestampMs = s => typeof s === 'string' && /(?:Z|[+-]00:00)$/.test(s) ? Date.parse(s) : NaN;
  const rawTimeChecks = { missingUtc: 0, outsideRequestedWindow: 0, invalidBlock: 0 };
  for (const capture of captures) for (const f of capture.response.departures) {
    const d = timestampMs(f.departure?.scheduledTime?.utc), a = timestampMs(f.arrival?.scheduledTime?.utc);
    if (!Number.isFinite(d) || !Number.isFinite(a)) rawTimeChecks.missingUtc++;
    else {
      if (a <= d || a - d > MS_DAY) rawTimeChecks.invalidBlock++;
      if (d < Date.parse(capture.windowStartUtc) || d >= Date.parse(capture.windowEndUtc)) rawTimeChecks.outsideRequestedWindow++;
    }
    const airport = f.arrival?.airport;
    if (!iata.test(airport?.iata)) continue;
    if (!airportRows.has(airport.iata)) airportRows.set(airport.iata, []);
    airportRows.get(airport.iata).push(airport);
  }
  const decisions = [...airportRows].map(([code, rows]) => airportIdentity(code, rows));
  const airports = [{ code: 'YYZ', city: 'YTO', timezone: 'America/Toronto', identitySource: 'unified Toronto market' },
    ...decisions.filter(a => a.status === 'mapped' && a.code !== 'YYZ')];
  const result = normalize({ schema: 'gv-adb-offline-v1', authorizedOffline: true, allowUnrecordedCaptureTime: true,
    from: DAY, to: DAY, asOf, airports, captures });
  return { captures, raw, airportRows, rawTimeChecks, decisions, airports, result };
}

function audit(folder, fareFile, asOf) {
  const { captures, raw, airportRows, rawTimeChecks, decisions, airports, result } = readOwnerSample(folder, asOf);
  const cities = new Map(catalogue({}).map(c => [c.code, c]));
  const geography = new Map(airports.map(a => [a.code, a]));
  const publicGraph = createNetwork(winter);
  const facts = [...evidence, { cityId: 'lisbon-pt', theme: 'history', fact: 'Alfama is a historic Lisbon district',
    confidence: 'primary-published', sourceUrl: 'https://www.visitlisboa.com/en/places/alfama' }];
  const routes = result.routeSamples.map(r => {
    const city = geography.get(r.to).city;
    const journeys = result.graph.flights.filter(f => f.to === r.to);
    const representative = [...journeys].sort((a, b) => a.minutes - b.minutes || a.departure - b.departure)[0];
    const daytime = wall => Number(wall.slice(11, 13)) >= 8 && Number(wall.slice(11, 13)) < 22;
    const interest = cities.has(city)
      ? interestMatch(interestProfile(cities.get(city), facts), ['history', 'culture'], representative.arrivalDate) : null;
    return { airport: r.to, city, confirmedOperatingInstances: r.confirmedOperatingInstances,
      unknownOperatorRecords: r.unknownOperatorRecords, shortestMinutes: representative.minutes,
      shortestArrivalDate: representative.arrivalDate,
      convenientClockTimedRecords: journeys.filter(f => daytime(f.departureLocal) && daytime(f.arrivalLocal)).length,
      shortestOperatingIdentityKnown: representative.operator != null, interest, weeklyFrequency: r.weeklyFrequency,
      seasonalService: r.seasonalService };
  });
  const special = result.graph.flights.find(f => f.number === 'AC265' && f.to === 'YWG');
  const oldDirections = new Set(publicGraph.flights.filter(f => f.departureDate === DAY && f.from === 'YYZ').map(f => f.to));
  const byTime = [...routes].sort((a, b) => a.shortestMinutes - b.shortestMinutes || a.airport.localeCompare(b.airport));
  const byInterest = [...byTime].sort((a, b) => (b.interest?.hits.length ?? 0) - (a.interest?.hits.length ?? 0));
  return { day: DAY, windows: captures.map(c => c.summary), captureTime: null, evaluationAsOf: asOf,
    clockData: { node: process.version, tzdb: process.versions.tz, icu: process.versions.icu }, rawTimeChecks,
    raw: { count: raw.length, codeshare: count(raw.map(f => f.codeshareStatus ?? 'missing')),
      reportedAirlines: new Set(raw.map(f => f.airline?.iata).filter(Boolean)).size,
      reportedDestinationCountriesOrTerritories: new Set(raw.map(f => f.arrival?.airport?.countryCode?.toUpperCase()).filter(Boolean)).size,
      noProviderRevisionTimestamp: raw.filter(f => !f.lastUpdatedUtc).length, destinationAirports: airportRows.size },
    identity: { statuses: count(decisions.map(r => r.status)), review: decisions.filter(r => r.status !== 'mapped') },
    normalized: { ...result.counts, rejected: result.rejected, timedRows: result.graph.flights.length,
      directions: routes.length, canonicalMarkets: new Set(routes.map(r => r.city)).size,
      withOperatingIdentity: result.graph.flights.filter(f => f.operator).length,
      overnightLocalArrivals: result.graph.flights.filter(f => f.arrivalDate > f.departureDate).length,
      arrivalClockCorrections: result.graph.flights.filter(f => f.clockFlags.includes('arrival')).length,
      departureClockCorrections: result.graph.flights.filter(f => f.clockFlags.includes('departure')).length,
      correctionsByAirport: count(result.graph.flights.filter(f => f.clockFlags.includes('arrival')).map(f => f.to)),
      minMinutes: Math.min(...routes.map(r => r.shortestMinutes)),
      maxMinutes: Math.max(...result.graph.flights.map(r => r.minutes)) },
    winnipegExample: special && { departureUtc: new Date(special.departure).toISOString(),
      arrivalUtc: new Date(special.arrival).toISOString(), arrivalLocal: special.arrivalLocal,
      durationMinutes: special.minutes, operator: special.operator, clockFlags: special.clockFlags },
    priceIndependent: { outboundPhysicalDirectionsNewToPublicJan12Graph: routes.filter(r => !oldDirections.has(r.airport)).length,
      completeTours: 0, reason: 'The recovered owner sample contains only YYZ departures',
      shortestOutbound: byTime.slice(0, 5), strongestDocumentedInterest: byInterest.filter(r => r.interest?.hits.length).slice(0, 5) },
    routes, farePreflight: fareInventory(fareFile, routes, publicGraph) };
}

if (require.main === module) {
  const [, , folder, asOf, fareFile] = process.argv;
  if (!folder || !asOf) throw new Error('Usage: node yyz-owner-audit.cjs <local authorized originals directory> <evaluation-as-of UTC> [fare snapshot]');
  console.log(JSON.stringify(audit(folder, fareFile, asOf), null, 2));
}
module.exports = { airportIdentity, audit, readOwnerSample };
