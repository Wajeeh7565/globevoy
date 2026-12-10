'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { execute } = require('../../ops/global-expansion/private-explore.cjs');

const now = () => Date.parse('2026-12-10T05:00:00Z');
const options = { apiKey: 'fixture', month: '2027-03', now, markets: new Map([['LIS', { destinationEligible: true, cityId: 'lisbon', market: 'LIS' }]]) };

function environment(t, { remaining = 202, loseResponse = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-explore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let searches = 0;
  const fetch = async raw => {
    const url = new URL(raw);
    if (url.pathname === '/account.json') return { ok: true, json: async () => ({
      account_id: 'fixture-account', plan_name: 'Free Plan', plan_monthly_price: 0, total_searches_left: remaining - searches,
      this_month_usage: 250 - remaining + searches, account_rate_limit_per_hour: 250, last_hour_searches: searches
    }) };
    searches++;
    assert.equal(url.searchParams.get('engine'), 'google_travel_explore');
    assert.equal(url.searchParams.get('month'), '3');
    const ledger = JSON.parse(fs.readFileSync(path.join(root, 'ledger.json')));
    assert.ok(Object.values(ledger.entries).some(entry => entry.status === 'reserved'));
    if (loseResponse) throw new Error('response lost');
    return { ok: true, status: 200, json: async () => ({ destinations: [
      { name: 'sample', country: 'Portugal', destination_airport: { code: 'LIS' }, flight_price: 300, start_date: '2027-03-03', end_date: '2027-03-10' }
    ] }) };
  };
  return { ...options, root, fetch, requests: () => searches };
}

test('private Explore reserves and sends exactly nine once and persists only aggregate results', async t => {
  const env = environment(t);
  const result = await execute({ ...env, baseline: new Set(['LIS|2027-03-03']) });
  assert.equal(result.successfulResponses, 9);
  assert.equal(result.uniqueEligibleRoundTrips, 1);
  assert.equal(result.incrementalAgainstExactOutbound, 0);
  assert.equal(result.observedAccountConsumption, 9);
  assert.equal(result.additionalProviderUsd, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(env.root, 'ledger.json'), 'utf8'), /fixture-account|LIS|Portugal|flight_price/);
  await execute(env);
  assert.equal(env.requests(), 9);
});

test('private Explore refuses insufficient allowance and does not resend uncertain attempts', async t => {
  const low = environment(t, { remaining: 8 });
  await assert.rejects(execute(low), /allowance/);
  assert.equal(low.requests(), 0);
  const lost = environment(t, { loseResponse: true });
  const report = await execute(lost);
  assert.equal(report.aborted, 'unsettled-provider-response');
  await assert.rejects(execute(lost), /Unsettled/);
  assert.equal(lost.requests(), 1);
  const continued = await execute({ ...lost, reconciliation: report });
  assert.equal(continued.entries[0].reason, 'response-unavailable-counted');
  assert.equal(lost.requests(), 2);
});



const { transferRequirements, priceVisitorBase } = require('../../backend/services/domain/schedules/visitor-base-transfer');
const { loadExpansion } = require('../../backend/services/domain/schedules/registry-expansion');

test('all surface identities have explicit requirements and no readiness claim', () => {
  const rows = transferRequirements();
  assert.equal(rows.length, 39);
  assert.equal(rows.flatMap(row => row.corridors).length, 39);
  assert.ok(rows.every(row => row.readyForInternalReview === false));
  assert.deepEqual(rows.find(row => row.cityId === 'gvdi-az-sheki').missing, ['approved-gateway']);
});

test('transfer pricing binds independent live quotes to the verified property, flights, and protected total', () => {
  const city = loadExpansion().byCityId.get('gvdi-uz-khiva');
  const base = { currency: 'USD', partyKey: '2A', includesMandatoryFees: true,
    observedAt: '2026-12-10T04:00:00Z', expiresAt: '2026-12-11T04:00:00Z' };
  const trip = { currency: 'USD', partyKey: '2A', arrivalAirport: 'UGC', returnAirport: 'UGC',
    arrivalUtc: '2027-03-04T14:00:00Z', returnDepartureUtc: '2027-03-08T18:00:00Z', protectedTotalMinor: 250_000 };
  trip.air = { ...base, ...trip, status: 'verified', evidenceRef: 'air-1', totalMinor: 120_000 };
  trip.stay = { ...base, status: 'verified', evidenceRef: 'stay-1', totalMinor: 100_000,
    availabilityVerified: true, cityId: city.cityId, propertyId: 'fixture-property',
    checkinDeadlineUtc: '2027-03-04T23:00:00Z', checkoutReadyUtc: '2027-03-08T08:00:00Z' };
  const quote = { ...base, source: 'supplier-live-quote', cityId: city.cityId, status: 'quoted', totalMinor: 12_000,
    airport: 'UGC', operator: 'fixture-operator', propertyId: trip.stay.propertyId, modes: ['road'] };
  const incoming = { ...quote, direction: 'to-visitor-base', evidenceRef: 'ground-1', providerOfferId: 'quote-1',
    departureUtc: '2027-03-04T16:45:00Z', arrivalUtc: '2027-03-04T17:45:00Z' };
  const returning = { ...quote, direction: 'to-airport', evidenceRef: 'ground-2', providerOfferId: 'quote-2',
    departureUtc: '2027-03-08T11:00:00Z', arrivalUtc: '2027-03-08T12:00:00Z' };
  const evaluate = (testTrip, offers) => priceVisitorBase(city, testTrip, offers, { now: now() });
  const verified = evaluate(trip, [incoming, returning]);
  assert.equal(verified.totalMinor, 244_000);
  assert.equal(verified.transfersMinor, 24_000);
  assert.equal(verified.servingEligible, false);
  assert.equal(evaluate({ ...trip, protectedTotalMinor: 240_000 }, [incoming, returning]), null);
  assert.equal(evaluate(trip, [incoming, { ...returning, propertyId: 'other' }]), null);
  assert.equal(evaluate(trip, [incoming, { ...returning, evidenceRef: 'ground-1' }]), null);
  assert.equal(evaluate(trip, [incoming, { ...returning, providerOfferId: 'quote-1' }]), null);
  assert.equal(evaluate(trip, [incoming, { ...returning, arrivalUtc: '2027-03-08T16:00:00Z' }]), null);
  assert.equal(evaluate(trip, [incoming, { ...returning, totalMinor: 0, source: 'estimate' }]), null);
  assert.equal(evaluate({ ...trip, air: { ...trip.air, arrivalAirport: 'TAS' } }, [incoming, returning]), null);
});

test('Lima schedule uses the airport ICAO code and excludes the Lima FIR code', () => {
  const { checkedManifest } = require('../../ops/global-expansion/schedule-plan.cjs');
  const manifest = checkedManifest();
  assert.equal(manifest.get('LIM').icao, 'SPJC');
  assert.ok(![...manifest.values()].some(airport => airport.icao === 'SPIM'));
});
