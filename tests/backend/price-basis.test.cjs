'use strict';
// GV-PRICE-BASIS: price semantics for solo travellers, couples, families and groups; hotels and hostels.
const test = require('node:test');
const assert = require('node:assert/strict');
const { toPartyTotal, tripTotal, isPartyTotal } = require('../../backend/services/domain/pricing/price-basis');

const SOLO = { adults: 1 }, COUPLE = { adults: 2 }, FAMILY = { adults: 2, children: 2, infants: 1 }, GROUP = { adults: 6 };
const live = { confidence: 'live-verified', taxes: 'included', fees: 'included', currency: 'USD' };
const flight = (extra) => ({ kind: 'flight', amount: 400, ...live, ...extra });
const stay = (extra) => ({ kind: 'stay', amount: 100, ...live, ...extra });

test('flights: per-passenger fares scale by fare units; party totals are never multiplied', () => {
  assert.equal(toPartyTotal(flight({ people: 'per-passenger' }), SOLO).amountUsd, 400);
  assert.equal(toPartyTotal(flight({ people: 'per-passenger' }), COUPLE).amountUsd, 800);
  assert.equal(toPartyTotal(flight({ people: 'per-passenger' }), GROUP).amountUsd, 2400);
  const fam = toPartyTotal(flight({ people: 'per-passenger' }), FAMILY);
  assert.equal(fam.amountUsd, 1640, '2 adults + 2 children + 10% infant allowance');
  assert.equal(fam.verified, false, 'the infant allowance is an estimate');
  assert.deepEqual(fam.unknowns, ['infant-fare-allowance']);
  for (const party of [SOLO, COUPLE, FAMILY, GROUP]) {
    const travellers = (party.adults || 0) + (party.children || 0) + (party.infants || 0);
    const total = toPartyTotal(flight({ people: 'party-total', amount: 1500, coverage: { passengers: travellers } }), party);
    assert.equal(total.amountUsd, 1500);
    assert.equal(total.verified, true);
  }
});

test('a party total for a different party is rejected, not rescaled', () => {
  assert.equal(toPartyTotal(flight({ people: 'party-total', coverage: { passengers: 2 } }), FAMILY).reason, 'price-basis-party-mismatch');
  assert.equal(toPartyTotal(stay({ unit: 'party-total', time: 'total-stay', coverage: { rooms: 1 } }), GROUP, { nights: 3 }).reason, 'price-basis-party-mismatch');
  assert.equal(toPartyTotal(stay({ unit: 'per-room', time: 'total-stay', coverage: { nights: 2 } }), COUPLE, { nights: 4 }).reason, 'price-basis-nights-mismatch');
});

test('normalizing twice never double counts (idempotent stamp)', () => {
  const once = toPartyTotal(flight({ people: 'per-passenger' }), GROUP);
  const twice = toPartyTotal(once, GROUP);
  assert.equal(twice, once);
  assert.equal(twice.amountUsd, 2400);
  assert.ok(isPartyTotal(once));
  assert.equal(JSON.parse(JSON.stringify(once)).amountUsd, 2400, 'serialisable');
  const s = toPartyTotal(stay({ unit: 'per-room', time: 'per-night' }), GROUP, { nights: 3 });
  assert.deepEqual(tripTotal([once, s, s]).problems, ['duplicate-component:same-object']);
  const withIds = [toPartyTotal(flight({ id: 'f1', people: 'per-passenger' }), GROUP), toPartyTotal(stay({ id: 'h1', unit: 'per-room', time: 'per-night' }), GROUP, { nights: 3 })];
  assert.deepEqual(tripTotal([...withIds, withIds[1]]).problems, ['duplicate-component:h1']);
  assert.deepEqual(tripTotal([flight({ people: 'per-passenger' })]).problems, ['component-not-normalized'], 'raw quotes cannot be summed');
});

test('hotels: per room per night, total stay, per property', () => {
  assert.equal(toPartyTotal(stay({ unit: 'per-room', time: 'per-night' }), SOLO, { nights: 4 }).amountUsd, 400);
  assert.equal(toPartyTotal(stay({ unit: 'per-room', time: 'per-night' }), COUPLE, { nights: 4 }).amountUsd, 400, 'a couple shares one room');
  assert.equal(toPartyTotal(stay({ unit: 'per-room', time: 'per-night' }), FAMILY, { nights: 4 }).amountUsd, 800, 'family of 4 + infant needs 2 rooms');
  assert.equal(toPartyTotal(stay({ unit: 'per-room', time: 'per-night' }), GROUP, { nights: 4 }).amountUsd, 1200, '6 adults need 3 rooms');
  assert.equal(toPartyTotal(stay({ unit: 'per-room', time: 'total-stay', coverage: { nights: 4 } }), GROUP, { nights: 4 }).amountUsd, 300);
  assert.equal(toPartyTotal(stay({ unit: 'per-property', time: 'per-night' }), GROUP, { nights: 4 }).amountUsd, 400, 'an apartment is one unit');
  assert.equal(toPartyTotal(stay({ unit: 'party-total', time: 'total-stay', coverage: { rooms: 2, nights: 4 } }), FAMILY, { nights: 4 }).amountUsd, 100);
  assert.equal(toPartyTotal(stay({ unit: 'per-room', time: 'per-night' }), SOLO).reason, 'price-basis-nights-required');
});

test('hostels: per bed per night counts beds for adults and children, not infants', () => {
  const bed = stay({ amount: 30, unit: 'per-bed', time: 'per-night', propertyType: 'hostel' });
  assert.equal(toPartyTotal(bed, SOLO, { nights: 5 }).amountUsd, 150);
  assert.equal(toPartyTotal(bed, COUPLE, { nights: 5 }).amountUsd, 300);
  assert.equal(toPartyTotal(bed, FAMILY, { nights: 5 }).amountUsd, 600);
  assert.equal(toPartyTotal(bed, GROUP, { nights: 5 }).amountUsd, 900);
  assert.equal(toPartyTotal({ ...bed, coverage: { beds: 2 } }, COUPLE, { nights: 5 }).reason, 'price-basis-party-mismatch');
});

test('unknown semantics are never verified and plan at the conservative end', () => {
  const f = toPartyTotal(flight({ people: 'unknown' }), COUPLE);
  assert.deepEqual([f.lowUsd, f.highUsd, f.amountUsd, f.verified], [400, 800, 800, false]);
  assert.deepEqual(f.unknowns, ['people-basis-unknown']);
  assert.equal(toPartyTotal(flight({ people: 'unknown' }), SOLO).verified, true, 'for one traveller the basis does not matter');
  const h = toPartyTotal(stay({ unit: 'unknown', time: 'unknown' }), GROUP, { nights: 3 });
  assert.deepEqual([h.lowUsd, h.highUsd, h.verified], [100, 900, false]);
  assert.deepEqual(h.unknowns.sort(), ['night-basis-unknown', 'room-basis-unknown']);
  const hostel = toPartyTotal(stay({ amount: 30, unit: 'unknown', time: 'per-night', propertyType: 'hostel' }), COUPLE, { nights: 2 });
  assert.deepEqual([hostel.lowUsd, hostel.highUsd, hostel.verified], [60, 120, false], 'a hostel price may be per bed');
  const noTaxes = toPartyTotal(flight({ people: 'per-passenger', taxes: undefined }), SOLO);
  assert.deepEqual([noTaxes.verified, noTaxes.unknowns], [false, ['taxes-unknown']]);
  const excluded = toPartyTotal(stay({ unit: 'per-room', time: 'per-night', taxes: 'excluded', taxesAmount: 12 }), SOLO, { nights: 2 });
  assert.deepEqual([excluded.amountUsd, excluded.verified], [224, true], 'known excluded taxes are added per unit and night');
  const excludedUnknown = toPartyTotal(stay({ unit: 'per-room', time: 'per-night', fees: 'excluded' }), SOLO, { nights: 2 });
  assert.deepEqual(excludedUnknown.unknowns, ['fees-excluded-amount-unknown']);
});

test('confidence: cached and estimated prices are never verified, even with full semantics', () => {
  for (const confidence of ['cached', 'estimated', undefined, 'LIVE']) {
    const r = toPartyTotal(flight({ people: 'per-passenger', confidence }), SOLO);
    assert.equal(r.verified, false);
  }
  const trip = tripTotal([toPartyTotal(flight({ id: 'a', people: 'per-passenger' }), COUPLE),
    toPartyTotal(stay({ id: 'b', unit: 'per-room', time: 'per-night', confidence: 'cached' }), COUPLE, { nights: 3 })]);
  assert.deepEqual([trip.amountUsd, trip.confidence, trip.verified], [1100, 'cached', false]);
});

test('currency: converted with an explicit rate; never assumed to be USD', () => {
  const cad = toPartyTotal(flight({ people: 'per-passenger', currency: 'CAD', fx: 0.73 }), COUPLE);
  assert.equal(cad.amountUsd, 584);
  assert.equal(toPartyTotal(flight({ people: 'per-passenger', currency: 'CAD' }), COUPLE).reason, 'price-basis-currency-unconvertible');
  assert.equal(toPartyTotal(flight({ people: 'per-passenger', currency: '' }), COUPLE).reason, 'price-basis-currency-unconvertible');
});

test('ground transfers: public per traveller, private per vehicle (party total)', () => {
  const rail = { kind: 'ground', amount: 40, people: 'per-passenger', ...live };
  assert.equal(toPartyTotal(rail, FAMILY).amountUsd, 200, 'every traveller including the infant, as traveller-pricing does');
  assert.equal(toPartyTotal({ ...rail, people: 'party-total' }, FAMILY).amountUsd, 40);
});

test('SerpApi Explore and Deals prices (round-trip party totals, estimated) for a family', () => {
  const explore = { kind: 'flight', amount: 2100, currency: 'USD', people: 'party-total', coverage: { passengers: 5 }, confidence: 'estimated', taxes: 'included', fees: 'unknown', source: 'serpapi-explore' };
  const r = toPartyTotal(explore, FAMILY);
  assert.deepEqual([r.amountUsd, r.verified], [2100, false]);
  const deals = { ...explore, people: 'unknown', coverage: undefined, source: 'serpapi-deals' };
  const d = toPartyTotal(deals, FAMILY);
  assert.equal(d.lowUsd, 2100);
  assert.equal(d.highUsd, 8610, 'if Deals were per passenger, the family would pay 4.1x');
  assert.ok(d.unknowns.includes('people-basis-unknown'));
});
