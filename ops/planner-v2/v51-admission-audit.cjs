'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const registry = require('../../backend/data/unified-city-registry-1000-668b.json').records;
const catalogue = require('../../backend/data/global-destination-catalogue.json').destinations;
const lodgings = require('../../backend/data/agoda-city-accommodation-summary.json');
const intelligence = require('../../backend/data/city-intelligence-510c.json').records;
const { AIRPORT_CORRECTIONS } = require('../../backend/services/domain/routing/airport-corrections');
const { summaryKey } = require('../../backend/services/domain/fare-map/agoda-summary-keys');

const IATA = /^[A-Z]{3}$/;
const NO_AIRLINE = new Set(['NAY', 'DKR', 'DET', 'ORL', 'BBU']);
const cities = new Map(registry.map(c => [c.cityId, c]));
const tourism = new Map(intelligence.map(c => [c.cityId, c]));
const goodIndex = lodgings.fields.indexOf('good3to4Stars');
const codes = new Map();
for (const city of catalogue) {
  if (!codes.has(city.cityCode)) codes.set(city.cityCode, []);
  codes.get(city.cityCode).push(city);
}

function zoneValid(zone) {
  if (!zone) return false;
  try { new Intl.DateTimeFormat('en-CA', { timeZone: zone }); return true; }
  catch { return false; }
}

function minutesBetween(a, b) { return (Date.parse(b) - Date.parse(a)) / 60000; }
function directionalProof(legs, from, to, cutoff) {
  return (legs || []).filter(l => from.includes(l.from) && to.includes(l.to) &&
    l.physicalScope === 'airport' && l.evidencePurpose === 'passenger-scheduled' && l.operatorConfirmed === true &&
    l.mirrored !== true && l.dateEstimated !== true && (l.stops === 0 || l.protected === true) && Date.parse(l.observedAt) <= cutoff &&
    minutesBetween(l.observedAt, new Date(cutoff).toISOString()) <= 72 * 60 &&
    minutesBetween(l.departureUtc, l.arrivalUtc) > 0 && minutesBetween(l.departureUtc, l.arrivalUtc) <= 24 * 60 &&
    minutesBetween(l.departureUtc, l.observedAt) < 0 && minutesBetween(new Date(cutoff).toISOString(), l.departureUtc) > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(l.departureLocalDate) && l.source);
}

function audit(handoff, earlier, owner, proof) {
  const cutoff = Date.parse(handoff.evidenceAsOf);
  assert.ok(Number.isFinite(cutoff));
  if (proof) assert.equal(Date.parse(proof.evidenceAsOf), cutoff, 'Dated proof must use the same cutoff as the handoff');
  const eligible = new Map(handoff.markets.map(m => [m.market, m]));
  const prior = new Map((earlier?.markets ?? []).map(m => [m.market, m]));
  const dated = new Map((proof?.markets ?? []).map(row => [row.market, row]));
  const candidates = [
    ...handoff.estimateOnlyTwoWay.map(row => ({ row, category: 'estimate-only' })),
    ...handoff.dynamicWithReturn.map(row => ({ row, category: 'dynamic' })),
  ];
  assert.equal(new Set(candidates.map(r => r.row.code)).size, candidates.length, 'Overlapping shortlist identities');
  return candidates.map(({ row, category }) => {
    const code = row.code, previous = prior.get(code), matches = codes.get(code) ?? [];
    const cat = matches.length === 1 ? matches[0] : null;
    const ids = [...new Set([previous?.cityId, ...(cat?.trustedDestinationIds ?? [])].filter(Boolean))];
    const city = ids.length === 1 ? cities.get(ids[0]) : null;
    const codeOwners = eligible.get(code);
    const aliasOwner = [...eligible.values()].find(m => m.market !== code &&
      (m.requestAirport === code || m.fareCityCode === code));
    const ownedAirport = (city?.origin?.airportCodes ?? cat?.flightableAirportCodes ?? []).filter(a => !NO_AIRLINE.has(a));
    const physical = city?.providers?.travelpayouts?.airportCodes ?? cat?.physicalAirportCodes ?? [];
    const preferred = (city && AIRPORT_CORRECTIONS[city.cityId]?.airport) ?? previous?.preferredAirport ??
      city?.origin?.preferredAirportCode ?? cat?.primaryAirportCode ?? null;
    const cityId = city?.cityId ?? (category === 'dynamic' ? cat?.catalogueId ?? null : null);
    const place = city ?? cat ?? {};
    const independent = !ids.length && category === 'dynamic' && cat?.sourceConfidence === 'high' &&
      cat.providerSupportStatus === 'flightable-airport-supported';
    const geo = Number.isFinite(place.latitude) && Math.abs(place.latitude) <= 90 &&
      Number.isFinite(place.longitude) && Math.abs(place.longitude) <= 180 && zoneValid(place.timeZone);
    const stable = Boolean(cityId && (city || independent) && geo && preferred && IATA.test(preferred) &&
      ownedAirport.includes(preferred) && physical.includes(preferred) && !NO_AIRLINE.has(preferred));
    const hotelKey = summaryKey({ unifiedRegistry: city }, code, {});
    const value = hotelKey ? lodgings.cities[hotelKey]?.[goodIndex] : null;
    const hotelCount = Number.isFinite(value) ? value : null;
    const mapping = previous?.accommodation?.agodaMapping ?? (independent && hotelCount != null ? 'exact-catalogue-market-summary' : null);
    const support = hotelCount >= 5 && (independent || /^(reconfirmed|resolved)-exact$/.test(mapping ?? ''));
    const ownerOut = (owner?.routes ?? []).filter(r => ownedAirport.includes(r.airport) && r.codexAccepted > 0);
    const current = dated.get(code);
    const out = directionalProof(current?.outbound, ['YYZ'], ownedAirport, cutoff);
    const back = directionalProof(current?.return, ownedAirport, ['YYZ'], cutoff);
    const reasons = [], rejected = [];
    if (codeOwners) rejected.push('already-in-eligible-set');
    if (aliasOwner && !city) rejected.push('code-owned-by-an-existing-market');
    if (preferred && NO_AIRLINE.has(preferred)) rejected.push('primary-airport-closed-or-no-airline-service');
    if (hotelCount != null && hotelCount < 5) rejected.push('dated-agoda-summary-below-five-qualified-properties');
    if (!stable) reasons.push('stable-independent-city-and-physical-airport-unconfirmed');
    if (!support) reasons.push('accommodation-mapping-or-qualified-supply-unconfirmed');
    if (!row.outMonths || !row.returnMonths) reasons.push('one-direction-of-market-level-evidence-missing');
    if (!out.length) reasons.push('exact-dated-outbound-schedule-and-fare-unconfirmed');
    if (!back.length) reasons.push('exact-dated-return-schedule-and-fare-unconfirmed');
    if (out.length && back.length && current?.feasibleStayProof !== true) reasons.push('applicable-stay-and-budget-compatibility-unconfirmed');
    const scores = tourism.get(city?.cityId)?.themeScores ?? null;
    return {
      market: code, category, status: rejected.length ? 'currently unsuitable' : reasons.length ? 'needs additional evidence' : 'ready for controlled admission',
      name: city?.displayName ?? cat?.canonicalCityName ?? previous?.name ?? null,
      identity: { cityId, country: place.countryCode ?? previous?.country ?? null, coordinates: geo ? [place.latitude, place.longitude] : null,
        timeZone: geo ? place.timeZone : null, preferredAirport: preferred, airports: physical, stable, aliasOwner: aliasOwner?.market ?? null },
      fares: { outboundMonths: row.outMonths, returnMonths: row.returnMonths, snapshot: handoff.evidenceAsOf,
        scope: 'freshness-screened market-month counts; row dates and prices omitted', exactDatedOutbound: out.length, exactDatedReturn: back.length },
      accommodation: { source: lodgings.source, key: hotelKey, qualifiedProperties: hotelCount, mapping, support, liveOffers: null },
      schedule: { confirmedOutbound: out.length, confirmedReturn: back.length,
        ownerOutboundOnly: ownerOut.map(r => ({ airport: r.airport, departures: r.codexAccepted })) },
      destinationRole: city?.destination?.regionCluster ? { reviewedGroup: city.group, region: city.destination.regionCluster, onwardEvidence: null } :
        { reviewedGroup: null, region: null, onwardEvidence: null },
      interest: scores ? { source: 'city-intelligence-510c', registryScores: scores, verifiedAttractions: null } : null,
      reasons: [...rejected, ...reasons],
    };
  });
}

if (require.main === module) {
  const [path, earlier, owner, proof] = process.argv.slice(2);
  if (!path) throw new Error('Usage: node ops/planner-v2/v51-admission-audit.cjs <local handoff> [prior coverage or -] [owner aggregate or -] [same-cutoff dated proof or -]');
  const read = p => !p || p === '-' ? null : JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  const input = read(path), rows = audit(input, read(earlier), read(owner), read(proof));
  const summary = Object.fromEntries(['estimate-only', 'dynamic'].map(category => {
    const group = rows.filter(r => r.category === category);
    return [category, { reviewed: group.length, stableIdentity: group.filter(r => r.identity.stable).length,
      supportedAccommodation: group.filter(r => r.accommodation.support).length,
      promising: group.filter(r => r.status === 'needs additional evidence' && r.identity.stable && r.accommodation.support).length,
      statuses: group.reduce((m, row) => { m[row.status] = (m[row.status] ?? 0) + 1; return m; }, {}) }];
  }));
  console.log(JSON.stringify({ source: input.id, evidenceAsOf: input.evidenceAsOf,
    manifestSha256: createHash('sha256').update(readFileSync(path)).digest('hex'), existingEligible: input.markets.length, summary, rows }, null, 2));
}

module.exports = { audit, directionalProof };
