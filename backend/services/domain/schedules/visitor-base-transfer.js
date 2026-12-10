'use strict';

const { connectVisitorBase, loadExpansion } = require('./registry-expansion');
const proofKey = value => typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,160}$/.test(value);
const money = value => Number.isSafeInteger(value) && value >= 0;
const fresh = (proof, now) => Date.parse(proof.observedAt) <= now && now < Date.parse(proof.expiresAt);

function transferRequirements(rows = loadExpansion().additions) {
  return rows.filter(city => city.requiresGatewayTransfer).map(city => ({
    cityId: city.cityId,
    countryCode: city.countryCode,
    readyForInternalReview: false,
    missing: city.surfaceGateways.length ? ['verified-property', 'independent-transfer-quotes'] : ['approved-gateway'],
    corridors: city.surfaceGateways.map(airport => ({ airport, directions: ['to-visitor-base', 'to-airport'] }))
  }));
}

// Internal pricing check for independently obtained supplier quotes. It does not grant serving eligibility.
function priceVisitorBase(city, itinerary, offers, { now = Date.now() } = {}) {
  if (!itinerary || !Array.isArray(offers) || !money(itinerary.protectedTotalMinor)) return null;
  const { currency, partyKey, stay, air, arrivalAirport, returnAirport, arrivalUtc, returnDepartureUtc } = itinerary;
  const pricedProof = proof => proof?.status === 'verified' && proof.includesMandatoryFees === true &&
    proof.currency === currency && proof.partyKey === partyKey && proofKey(proof.evidenceRef) &&
    money(proof.totalMinor) && fresh(proof, now);
  if (!pricedProof(air) || !pricedProof(stay) || air.arrivalAirport !== arrivalAirport || air.returnAirport !== returnAirport ||
      air.arrivalUtc !== arrivalUtc || air.returnDepartureUtc !== returnDepartureUtc || air.evidenceRef === stay.evidenceRef) return null;
  const seen = new Map();
  for (const offer of offers) {
    if (offer?.source !== 'supplier-live-quote' || offer.propertyId !== stay.propertyId ||
        !proofKey(offer.evidenceRef) || !proofKey(offer.providerOfferId) || !proofKey(offer.operator) ||
        [air.evidenceRef, stay.evidenceRef].includes(offer.evidenceRef)) continue;
    const key = offer.operator + '|' + offer.providerOfferId;
    // Exclude conflicting copies of a supplier quote. Each direction needs independent evidence.
    if (seen.has(key)) seen.set(key, null);
    else seen.set(key, offer);
  }
  const quotes = [...seen.values()].filter(Boolean);
  const selection = connectVisitorBase(city, itinerary, quotes, { now });
  if (!selection || selection.inbound.evidenceRef === selection.outbound.evidenceRef) return null;
  const totalMinor = air.totalMinor + stay.totalMinor + selection.itineraryTransferCostMinor;
  if (!money(totalMinor) || totalMinor > itinerary.protectedTotalMinor) return null;
  return {
    status: 'internal-priced-transfer-review', cityId: city.cityId, propertyId: stay.propertyId, currency,
    airMinor: air.totalMinor, stayMinor: stay.totalMinor, transfersMinor: selection.itineraryTransferCostMinor, totalMinor,
    components: [selection.inbound, selection.outbound].map(offer => ({
      airport: offer.airport, direction: offer.direction, operator: offer.operator,
      departureUtc: offer.departureUtc, arrivalUtc: offer.arrivalUtc, totalMinor: offer.totalMinor,
      evidenceRef: offer.evidenceRef
    })),
    servingEligible: false
  };
}

module.exports = { transferRequirements, priceVisitorBase };
