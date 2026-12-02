'use strict';
// GV-REC-WEEK1: FARE_MAP_LAYOVER_RULE (30 Nov 2026 meeting): direct flights preferred when reasonably
// priced; connections under 4 h are normal; 4-24 h are rejected; 24 h or more are flagged as possible
// stopovers, never shown as ordinary connecting flights. No extra provider request.
const test = require('node:test');
const assert = require('node:assert/strict');
const { layoverRule, applyRule, _internal } = require('../../backend/services/domain/live-fares/flight-quality-rule');

const seg = (from, to, dep, arr, durationMinutes) => ({ from, to, departLocal: dep, arriveLocal: arr, durationMinutes });
const fare = (amount, segments, extra = {}) => ({ usableFare: true, partyTotalAmount: amount, currency: 'CAD', stops: segments.length - 1, segments, ...extra });
const direct = fare(520, [seg('YYZ', 'LIS', '2027-03-12T21:00', '2027-03-13T09:00')]);
const threeHours = fare(480, [seg('YYZ', 'BOS', '2027-03-12T08:00', '2027-03-12T09:30'), seg('BOS', 'LIS', '2027-03-12T12:30', '2027-03-12T23:00')]);
const elevenHours = fare(300, [seg('YYZ', 'IST', '2027-03-12T08:00', '2027-03-13T03:00'), seg('IST', 'LIS', '2027-03-13T14:00', '2027-03-13T17:00')]);
const twoDays = fare(260, [seg('YYZ', 'KEF', '2027-03-12T20:00', '2027-03-13T06:00'), seg('KEF', 'LIS', '2027-03-15T07:00', '2027-03-15T12:00')]);
const twoStops = fare(250, [seg('YYZ', 'JFK', '2027-03-12T06:00', '2027-03-12T07:30'), seg('JFK', 'MAD', '2027-03-12T09:00', '2027-03-12T21:00'), seg('MAD', 'LIS', '2027-03-12T22:30', '2027-03-12T23:30')]);
const all = [direct, threeHours, elevenHours, twoDays, twoStops];
const ON = { FARE_MAP_LAYOVER_RULE: 'on' };

test('off by default: the result is unchanged', () => {
  assert.equal(layoverRule({}), null);
  const r = { ok: true, cheapest: twoStops, itineraries: all };
  assert.equal(applyRule(r, layoverRule({})), r);
});

test('defaults: under 4 h is normal, 4-24 h rejected, 24 h or more flagged as a stopover, two stops rejected', () => {
  const rule = layoverRule(ON);
  assert.deepEqual(rule, { maxStops: 1, maxConnectionMin: 240, directPremiumPct: 15 });
  assert.equal(_internal.check(threeHours, rule), 'ok');
  assert.equal(_internal.check(elevenHours, rule), 'long-layover');
  assert.equal(_internal.check(twoDays, rule), 'stopover');
  assert.equal(_internal.check(twoStops, rule), 'too-many-stops');
  const out = applyRule({ ok: true, itineraries: [threeHours, elevenHours, twoDays, twoStops] }, rule);
  assert.equal(out.cheapest, threeHours);
  assert.deepEqual(out.layoverRule.rejected, { 'too-many-stops': 1, 'long-layover': 1, stopover: 1 });
  assert.deepEqual(out.layoverRule.stopoverOpportunities, [{ airport: 'KEF', hours: 49, price: 260, currency: 'CAD', sameTicket: true }]);
});

test('a reasonably priced direct flight is preferred; an expensive one is not', () => {
  const rule = layoverRule(ON);
  assert.equal(applyRule({ ok: true, itineraries: all }, rule).cheapest, direct, 'C$520 direct is within 15% of C$480');
  const dear = { ...direct, partyTotalAmount: 600 };
  assert.equal(applyRule({ ok: true, itineraries: [dear, threeHours] }, rule).cheapest, threeHours);
  assert.equal(applyRule({ ok: true, itineraries: [dear, threeHours] }, layoverRule({ ...ON, FARE_MAP_DIRECT_PREMIUM_PCT: '30' })).cheapest, dear);
});

test('the maximum normal connection is configurable but always stays below a day', () => {
  assert.equal(_internal.check(threeHours, layoverRule({ ...ON, FARE_MAP_MAX_CONNECTION_MIN: '120' })), 'long-layover');
  assert.equal(layoverRule({ ...ON, FARE_MAP_MAX_CONNECTION_MIN: '2000' }).maxConnectionMin, 240, 'out of range falls back to 4 h');
  assert.equal(applyRule({ ok: true, itineraries: all }, layoverRule({ ...ON, FARE_MAP_MAX_STOPS: '0' })).cheapest, direct);
});

test('only stopovers or long layovers leave the leg without a fare; unknown times use total minus flying time', () => {
  const rule = layoverRule(ON);
  const none = applyRule({ ok: true, itineraries: [elevenHours, twoDays] }, rule);
  assert.equal(none.cheapest, null);
  assert.equal(none.layoverRule.stopoverOpportunities.length, 1);
  const unknown = fare(200, [seg('YYZ', 'BOS', null, null, 90), seg('BOS', 'LIS', null, null, 660)], { durationMinutes: 90 + 660 + 600 });
  assert.equal(_internal.check(unknown, rule), 'long-layover');
  assert.equal(_internal.check({ ...unknown, durationMinutes: 90 + 660 + 150 }, rule), 'ok');
  const failed = { ok: false, reason: 'ignav-timeout' };
  assert.equal(applyRule(failed, rule), failed);
});
