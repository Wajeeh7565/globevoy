'use strict';
// GV-REC-V2-020: choosing how a party sleeps in one city, priced from the hotel prior (planning only).
// Options: private rooms at each tier (budget, standard, comfort) and, for adult-only parties that allow it, hostel
// dorm beds. Party, rooms and occupancy come from the existing traveller rules (traveller-pricing normalizeParty:
// max adults and guests per room, the GV-PROD-669D family rule); totals go through price-basis so per-room,
// per-bed and per-night prices are multiplied exactly once.
// Rules added here (each an explicit, documented assumption until permitted data replaces it):
//   - a room sleeping 3 or more guests costs 1.2x a double (extra bed or triple room);
//   - stays of 7 nights or more cost 0.93x per night (weekly rate);
//   - taxes: a prior marked tax-inclusive adds nothing; a known exclusive rate is added; otherwise 12% is added and
//     'taxes-estimated' is listed.
// The result is a distribution per option (mu, sd of the total) for the chance constraint, plus the best option:
// the cheapest planning total that meets the requested minimum tier. Dorm beds are offered only when asked for
// (allowDorm and minTier 'hostel-bed'): live verification today covers hotels, not dorm beds.
const { normalizeParty } = require('./traveller-pricing');
const { toPartyTotal } = require('./price-basis');
const { TIERS } = require('./hotel-prior');
const TRIPLE_FACTOR = 1.2, WEEKLY_FACTOR = 0.93, TAX_ALLOWANCE = 0.12;

function planStay({ hotelPrior, city, month, nights, query = {}, party: given, minTier = 'budget', allowDorm = false, taxRate = null } = {}) {
  const party = given || normalizeParty(query);
  if (!(Number.isInteger(nights) && nights >= 1)) return { ok: false, reason: 'nights-required' };
  const guests = party.adults + party.children;
  const minRank = TIERS[minTier]?.rank ?? 1;
  const options = [];
  for (const tier of Object.keys(TIERS)) {
    const t = TIERS[tier];
    if (t.unit === 'per-bed' && (!allowDorm || party.children > 0 || party.infants > 0)) continue; // dorms: adults only
    const p = hotelPrior.prior(city, month, tier, nights);
    if (!p) continue;
    const perRoomGuests = Math.ceil(guests / party.rooms);
    const occupancy = t.unit === 'per-room' && perRoomGuests >= 3 ? TRIPLE_FACTOR : 1;
    const weekly = nights >= 7 ? WEEKLY_FACTOR : 1;
    const nightly = p.medianUsd * occupancy * weekly;
    const knownRate = taxRate != null && taxRate !== '' && Number(taxRate) >= 0 ? Number(taxRate) : null;
    const unknownTax = p.taxesIncluded !== true && knownRate == null;
    const taxShare = p.taxesIncluded === true ? 0 : knownRate != null ? knownRate : TAX_ALLOWANCE;
    const quote = { kind: 'stay', amount: nightly, currency: 'USD', unit: t.unit, time: 'per-night', confidence: 'estimated',
      taxes: taxShare ? 'excluded' : 'included', taxesAmount: taxShare ? nightly * taxShare : undefined, fees: 'included', source: 'hotel-prior:' + p.level, id: `${city.code}:${tier}` };
    const total = toPartyTotal(quote, {}, { party, nights });
    if (!total.ok) continue;
    const units = t.unit === 'per-bed' ? guests : party.rooms;
    options.push({ tier, unit: t.unit, units, nights, rooms: t.unit === 'per-room' ? party.rooms : 0, beds: t.unit === 'per-bed' ? guests : 0,
      nightlyUsd: Math.round(nightly * 100) / 100, totalUsd: total.amountUsd, p10Usd: Math.round(total.amountUsd * Math.exp(-1.2816 * p.logSd)),
      p90Usd: Math.round(total.amountUsd * Math.exp(1.2816 * p.logSd)), mu: Math.log(total.amountUsd), sd: p.logSd,
      meetsTier: t.rank >= minRank, rank: t.rank, priorLevel: p.level, source: p.source,
      currency: p.currency || 'USD',
      occupancyBasis: p.occupancyBasis || (t.unit === 'per-bed' ? 'per-bed' : 'per-room-double'),
      taxBasis: p.taxBasis || (p.taxesIncluded === true ? 'taxes-included' : knownRate != null ? 'known-tax-rate' : 'taxes-estimated'),
      ...(p.holidayNights ? { holidayNights: p.holidayNights } : {}),
      ...(p.evidenceAgeDays ? { evidenceAgeDays: p.evidenceAgeDays } : {}),
      assumptions: [...(occupancy > 1 ? ['triple-room-factor'] : []), ...(weekly < 1 ? ['weekly-rate'] : []), ...(unknownTax ? ['taxes-estimated'] : []), ...(p.seasonIndex ? ['flight-seasonality-proxy'] : []), ...(p.evidenceTags || [])],
      estimateOnly: true, verificationRequired: true });
  }
  options.sort((a, b) => a.totalUsd - b.totalUsd || b.rank - a.rank);
  const best = options.find(o => o.meetsTier) || null;
  return { ok: !!best, reason: best ? null : 'no-option-meets-tier', best, options, party: { adults: party.adults, children: party.children, infants: party.infants, rooms: party.rooms } };
}

module.exports = { planStay, TRIPLE_FACTOR, WEEKLY_FACTOR, TAX_ALLOWANCE };
