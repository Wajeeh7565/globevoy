'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { audit, directionalProof } = require('./v51-admission-audit.cjs');
const { calendarCohort } = require('./v52-pipeline.cjs');
const { stopRequirement } = require('../../backend/services/domain/routing/stay-burden');
const { distanceKm } = require('../../backend/services/domain/flight-intelligence/network');
const { catalogue } = require('../../backend/services/domain/planner-v2/city-catalogue');
const toronto = catalogue({ codes: ['YTO'] })[0];

const read = path => !path || path === '-' ? null : JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const positive = n => Number.isFinite(n) && n > 0;
const dateInZone = (time, zone) => {
  try { return new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(time)); }
  catch { return null; }
};

function compatibleProof(bundle, row, cutoff) {
  const pkg = bundle?.package;
  const { preferredAirport: airport, timeZone, coordinates } = row.identity;
  if (!pkg || !airport || !timeZone || !row.identity.stable || pkg.cohortId !== bundle.cohortId ||
    typeof pkg.cohortId !== 'string' || !pkg.cohortId || !positive(pkg.protectedLimitUsd) ||
    !positive(pkg.submittedUsd) || pkg.protectedLimitUsd > pkg.submittedUsd * 0.9 ||
    !Number.isInteger(pkg.adults) || pkg.adults < 1) return null;
  const provenance = l => l.cohortId === pkg.cohortId && l.fareBasisCompatible === true &&
    l.currency === 'USD' && l.fareUnits === pkg.adults && positive(l.totalUsd) &&
    Number.isInteger(l.stops) && l.stops >= 0 && (l.stops === 0 || l.protected === true) &&
    l.departureLocalDate === dateInZone(l.departureUtc, l.from === 'YYZ' ? 'America/Toronto' : timeZone);
  const outbound = directionalProof(bundle.outbound, ['YYZ'], [airport], cutoff).find(l => l.id === pkg.outboundId && provenance(l));
  const back = directionalProof(bundle.return, [airport], ['YYZ'], cutoff).find(l => l.id === pkg.returnId && provenance(l));
  const stay = pkg.stay;
  if (!outbound || !back || !stay || stay.cityId !== row.identity.cityId || stay.occupancyAdults !== pkg.adults ||
    stay.checkIn !== dateInZone(outbound.arrivalUtc, timeZone) || stay.checkOut !== back.departureLocalDate ||
    Date.parse(stay.checkOut) - Date.parse(stay.checkIn) < 2 * 86400000 ||
    stay.allFeesIncluded !== true || !positive(stay.totalUsd) ||
    !stay.source || !stay.observationId || Date.parse(stay.observedAt) > cutoff ||
    !(Date.parse(stay.observedAt) >= cutoff - 72 * 3600000)) return null;
  if (!toronto || !coordinates) return null;
  const [latitude, longitude] = coordinates;
  const distance = distanceKm(toronto, { latitude, longitude });
  if (distance == null) return null;
  const hours = leg => (Date.parse(leg.arrivalUtc) - Date.parse(leg.departureUtc)) / 3600000 + 3.5;
  const nights = (Date.parse(stay.checkOut) - Date.parse(stay.checkIn)) / 86400000;
  if (!stopRequirement({ nights, inboundKm: distance, outboundKm: distance,
    inboundHours: hours(outbound), outboundHours: hours(back) }).ok) return null;
  const total = outbound.totalUsd + back.totalUsd + stay.totalUsd;
  if (total > pkg.protectedLimitUsd) return null;
  return { compatible: true, outboundId: outbound.id, returnId: back.id };
}

function review(handoff, earlier, owner, matrix, proofs = null) {
  const cutoff = Date.parse(handoff.builtAt);
  const verifiedPrior = earlier && Date.parse(earlier.cutoff) <= Date.parse(handoff.evidenceAsOf) ? earlier : null;
  const baseline = audit(handoff, verifiedPrior, owner, null);
  const eligibleIds = new Set(handoff.markets.map(m => m.cityId));
  const coveredAirports = new Map(handoff.markets.map(m => [m.requestAirport, m.market]));
  const dynamic = new Map(handoff.v51.dynamicDestinations.map(r => [r.code, r]));
  assert.ok(!proofs || Date.parse(proofs.asOf) === cutoff, 'Proof manifest cutoff must match the post-collection cohort');
  const proofByCode = new Map((proofs?.markets ?? []).map(r => [r.market, r]));
  assert.equal(proofByCode.size, (proofs?.markets ?? []).length, 'Duplicate proof market');
  const candidates = new Set(baseline.map(row => row.market));
  assert.ok([...proofByCode.keys()].every(code => candidates.has(code)), 'Unknown proof market');
  return baseline.map(row => {
    const { preferredAirport: airport } = row.identity;
    const rated = dynamic.get(row.market);
    const stableIdAlreadyInMarket = eligibleIds.has(row.identity.cityId);
    const airportClaim = coveredAirports.get(airport);
    const duplicate = stableIdAlreadyInMarket || Boolean(airportClaim) || row.reasons.includes('code-owned-by-an-existing-market');
    const directions = airport ? [
      matrix.datesFor('YYZ', airport).filter(c => cutoff - Date.parse(c.observedAt) <= 7 * 86400000).length,
      matrix.datesFor(airport, 'YYZ').filter(c => cutoff - Date.parse(c.observedAt) <= 7 * 86400000).length,
    ] : [0, 0];
    const proof = compatibleProof(proofByCode.get(row.market), row, cutoff);
    const blockers = [];
    if (duplicate) blockers.push('existing-stable-id-or-physical-airport-owner');
    if (!row.identity.stable) blockers.push('identity-or-provider-mapping-unconfirmed');
    if (!row.accommodation.support) blockers.push(row.accommodation.qualifiedProperties != null &&
      row.accommodation.qualifiedProperties < 5 ? 'qualified-accommodation-below-five' : 'accommodation-mapping-or-qualified-supply-unconfirmed');
    if (!directions[0] || !directions[1]) blockers.push('missing-one-or-both-physical-calendar-directions');
    if (!proof) blockers.push('compatible-dated-flight-and-stay-product-proof-missing');
    const relevance = row.interest?.registryScores ? 'modeled-registry-profile' : 'requires-destination-review';
    if (relevance === 'requires-destination-review') blockers.push('tourism-relevance-review-required');
    if (rated?.tier === 'near-eligible-market') blockers.push('review-independent-visitor-role-near-eligible-market');
    const hardBlock = duplicate || row.status === 'currently unsuitable';
    return { ...row, originalStatus: row.status, actionableBlockers: blockers,
      status: hardBlock ? 'currently unsuitable' : blockers.filter(x => x !== 'missing-one-or-both-physical-calendar-directions').length ?
        'needs additional evidence' : 'ready for controlled admission',
      priority52: row.status === 'needs additional evidence' && row.identity.stable && row.accommodation.support,
      refreshed: { asOf: handoff.builtAt, physicalOutboundCalendarDates: directions[0], physicalReturnCalendarDates: directions[1],
        matchedProtectedPackage: proof, monthlyEvidenceTier: rated?.tier ?? null, nearestEligible: rated?.nearestEligible ?? null,
        existingPhysicalAirportOwner: airportClaim ?? null, tourismRelevance: relevance } };
  });
}

if (require.main === module) {
  const [handoffPath, matrixPath, earlierPath, ownerPath, proofPath] = process.argv.slice(2);
  assert.ok(matrixPath, 'Usage: v52-admission.cjs <post-collection handoff> <after calendar> [v49 metadata or -] [owner aggregate or -] [same-cutoff proof manifest]');
  const handoff = read(handoffPath), { matrix, sha256 } = calendarCohort(matrixPath, Date.parse(handoff.builtAt));
  const rows = review(handoff, read(earlierPath), read(ownerPath), matrix, read(proofPath));
  assert.equal(rows.length, 143);
  assert.equal(rows.filter(r => r.priority52).length, 52);
  const tally = values => values.reduce((out, v) => (out[v] = (out[v] ?? 0) + 1, out), {});
  const summarize = group => ({ size: group.length, status: tally(group.map(r => r.status)),
    blockers: tally(group.flatMap(r => r.actionableBlockers)),
    calendarBothDirections: group.filter(r => r.refreshed.physicalOutboundCalendarDates > 0 && r.refreshed.physicalReturnCalendarDates > 0).length });
  console.log(JSON.stringify({ handoff: handoff.id, asOf: handoff.builtAt,
    handoffSha256: createHash('sha256').update(readFileSync(handoffPath)).digest('hex'),
    calendarSha256: sha256, productionChanges: 0,
    summary: { all: summarize(rows), priority: summarize(rows.filter(r => r.priority52)) }, rows }, null, 2));
}

module.exports = { compatibleProof, review };
