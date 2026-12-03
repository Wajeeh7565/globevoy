'use strict';
// GV-PRICE-BASIS: one explicit description of what a supplier price covers, and one way to turn it into the
// party's total for the trip. It is used by new sources (SerpApi Explore/Deals, Ignav calendars) and the
// benchmark. Existing production pricing (traveller-pricing.js) is unchanged; party and room rules come from it.
//
// A quote says:
//   kind        flight | stay | ground
//   amount, currency (ISO 4217), fx (USD per 1 unit of currency; required unless USD)
//   people      per-passenger | party-total | unknown      (flights and ground)
//   unit        per-room | per-bed | per-property | party-total | unknown   (stays)
//   time        per-night | total-stay | unknown            (stays)
//   taxes, fees included | excluded | unknown; when excluded, taxesAmount / feesAmount if known, on the same
//               basis as amount (per passenger, per room-night ...)
//   coverage    { passengers, rooms, beds, nights } the supplier priced (when the basis is a total)
//   confidence  live-verified | cached | estimated
//
// Rules:
//   - A party total is never multiplied by passengers, rooms or nights again. toPartyTotal() stamps its result,
//     and a stamped result passes through unchanged (idempotent), so a second pass cannot double count.
//   - A total for a different party (passengers, rooms, beds or nights) is not rescaled: it is rejected.
//   - Unknown semantics are never verified. Unknown people/unit/time give a range (low: total, high: multiplied)
//     and the planning figure is the high end; unknown taxes or fees and the infant allowance are listed in
//     `unknowns`. `verified` is true only for a live-verified quote with no unknowns.
const { normalizeParty } = require('./traveller-pricing');

const PRICE_BASIS_VERSION = 'GV-PRICE-BASIS-1';
const STAMP = Symbol.for('globevoy.price-basis.party-total');
const CONFIDENCE = ['live-verified', 'cached', 'estimated'];
const PEOPLE = ['per-passenger', 'party-total', 'unknown'];
const UNIT = ['per-room', 'per-bed', 'per-property', 'party-total', 'unknown'];
const TIME = ['per-night', 'total-stay', 'unknown'];
const INCL = ['included', 'excluded', 'unknown'];

const pick = (value, allowed, fallback = 'unknown') => allowed.includes(String(value || '').toLowerCase()) ? String(value).toLowerCase() : fallback;
const money = n => Math.round(n * 100) / 100;
const positive = n => Number.isFinite(Number(n)) && Number(n) > 0;

function toUsd(amount, quote) {
  const currency = String(quote.currency || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  if (currency === 'USD') return Number(amount);
  return positive(quote.fx) ? Number(amount) * Number(quote.fx) : null;
}

// Beds a hostel party needs: one per adult and child; infants share.
const bedsFor = party => party.adults + party.children;

function extras(quote, unknowns) {
  let add = 0;
  for (const part of ['taxes', 'fees']) {
    const state = pick(quote[part], INCL);
    if (state === 'excluded') {
      if (quote[part + 'Amount'] != null && Number(quote[part + 'Amount']) >= 0) add += Number(quote[part + 'Amount']);
      else unknowns.push(part + '-excluded-amount-unknown');
    } else if (state === 'unknown') unknowns.push(part + '-unknown');
  }
  return add;
}

// Returns { ok, amountUsd, lowUsd, highUsd, verified, confidence, unknowns, multiplier, basis } or { ok:false, reason }.
function toPartyTotal(quote, query = {}, options = {}) {
  if (quote && quote[STAMP]) return quote;
  if (!quote || !['flight', 'stay', 'ground'].includes(quote.kind) || !(Number(quote.amount) >= 0)) return { ok: false, reason: 'price-basis-invalid-quote' };
  const party = options.party || normalizeParty(query);
  const nights = Number(options.nights ?? query.nights);
  const confidence = pick(quote.confidence, CONFIDENCE, 'estimated');
  const coverage = quote.coverage || {};
  const unknowns = [];
  let low, high, multiplier;
  const amount = Number(quote.amount) + extras(quote, unknowns);

  if (quote.kind === 'flight' || quote.kind === 'ground') {
    const people = pick(quote.people, PEOPLE);
    // Ground: private transfers are priced per vehicle (party), public per traveller (as traveller-pricing).
    const perPerson = quote.kind === 'flight' ? party.flightFareUnits : party.travellers;
    if (people === 'party-total') {
      if (coverage.passengers != null && Number(coverage.passengers) !== party.travellers) return { ok: false, reason: 'price-basis-party-mismatch' };
      low = high = amount; multiplier = 1;
    } else if (people === 'per-passenger') {
      low = high = amount * perPerson; multiplier = perPerson;
      if (quote.kind === 'flight' && party.infants > 0) unknowns.push('infant-fare-allowance');
    } else {
      low = amount; high = amount * perPerson; multiplier = perPerson;
      if (party.travellers > 1) unknowns.push('people-basis-unknown');
    }
  } else {
    if (!positive(nights) || !Number.isInteger(nights)) return { ok: false, reason: 'price-basis-nights-required' };
    const unit = pick(quote.unit, UNIT), time = pick(quote.time, TIME);
    const units = unit === 'per-room' ? party.rooms : unit === 'per-bed' ? bedsFor(party) : 1;
    if (unit === 'party-total') {
      if ((coverage.rooms != null && Number(coverage.rooms) !== party.rooms) || (coverage.passengers != null && Number(coverage.passengers) !== party.travellers))
        return { ok: false, reason: 'price-basis-party-mismatch' };
    }
    if (unit === 'per-bed' && coverage.beds != null && Number(coverage.beds) !== 1) return { ok: false, reason: 'price-basis-party-mismatch' };
    if (time === 'total-stay' && coverage.nights != null && Number(coverage.nights) !== nights) return { ok: false, reason: 'price-basis-nights-mismatch' };
    const nightFactor = time === 'per-night' ? nights : 1;
    // Unknown unit: a hostel price may be per bed, anything else per room.
    const unitHigh = unit === 'unknown' ? Math.max(party.rooms, quote.propertyType === 'hostel' ? bedsFor(party) : 1) : units;
    const timeHigh = time === 'unknown' ? nights : nightFactor;
    low = amount * (unit === 'unknown' ? 1 : units) * (time === 'unknown' ? 1 : nightFactor);
    high = amount * unitHigh * timeHigh;
    multiplier = unitHigh * timeHigh;
    if (unit === 'unknown' && unitHigh > 1) unknowns.push('room-basis-unknown');
    if (time === 'unknown' && nights > 1) unknowns.push('night-basis-unknown');
  }

  const lowUsd = toUsd(low, quote), highUsd = toUsd(high, quote);
  if (lowUsd == null || highUsd == null) return { ok: false, reason: 'price-basis-currency-unconvertible' };
  const result = {
    ok: true, version: PRICE_BASIS_VERSION, kind: quote.kind,
    amountUsd: money(highUsd), lowUsd: money(lowUsd), highUsd: money(highUsd),
    multiplier, confidence, unknowns,
    verified: confidence === 'live-verified' && unknowns.length === 0,
    basis: 'party-total', source: quote.source || null, id: quote.id || null,
    party: { adults: party.adults, children: party.children, infants: party.infants, rooms: party.rooms, nights: quote.kind === 'stay' ? nights : null }
  };
  Object.defineProperty(result, STAMP, { value: true, enumerable: false });
  return result;
}

// Adds party totals for one trip. Each component must have a distinct id (the same supplier price twice is a
// double count). The trip is verified only if every component is.
function tripTotal(components) {
  const seen = new Set(), objects = new Set(), problems = [];
  let amount = 0, low = 0, high = 0;
  for (const c of components) {
    if (!c || !c[STAMP] || !c.ok) { problems.push('component-not-normalized'); continue; }
    if (objects.has(c)) { problems.push('duplicate-component:' + (c.id || 'same-object')); continue; }
    objects.add(c);
    if (c.id) { if (seen.has(c.id)) { problems.push('duplicate-component:' + c.id); continue; } seen.add(c.id); }
    amount += c.amountUsd; low += c.lowUsd; high += c.highUsd;
  }
  if (problems.length) return { ok: false, reason: 'price-basis-trip-invalid', problems };
  const unknowns = [...new Set(components.flatMap(c => c.unknowns))];
  const rank = { 'live-verified': 0, cached: 1, estimated: 2 };
  const confidence = components.reduce((worst, c) => rank[c.confidence] > rank[worst] ? c.confidence : worst, 'live-verified');
  return { ok: true, amountUsd: money(amount), lowUsd: money(low), highUsd: money(high), unknowns, confidence,
    verified: components.length > 0 && components.every(c => c.verified) };
}

module.exports = { PRICE_BASIS_VERSION, toPartyTotal, tripTotal, isPartyTotal: q => !!(q && q[STAMP]) };
