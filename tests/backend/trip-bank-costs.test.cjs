'use strict';
// GV-TRIP-BANK-PROD-002: the monthly cost calculator (ops/trip-bank/costs.cjs) that the release document and the dashboard use.
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), { execFileSync } = require('node:child_process');
const file = path.join(__dirname, '../../ops/trip-bank/costs.cjs'), C = require(file), near = (a, b, d = 0.01) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);

test('every flight request is counted once, and the total is what V55 costs today plus the extra', () => {
  for (const searches of C.TRAFFIC) for (const bookings of [0, 1, 10]) {
    const m = C.month({ searches, bookings }), r = m.requests;
    near(r.search + r.explore + r.calendar + r.checker, r.flights); near(r.searchStays + r.exploreStays + r.checkerStays, r.stays); near(m.v55.flights + m.extra.flights, r.flights); near(m.v55.usd + m.extra.usd, m.total.usd);
    near(m.v55.usdIfHotelsBilled + m.extra.usd + m.extra.hotelsUsd, m.total.usdIfHotelsBilled); assert.ok(m.extra.usdListPrice >= m.extra.usd);
  }
});
test('the checker only gets what customers and the calendar leave, exactly like the job itself', () => {
  const J = require('../../backend/services/domain/trip-bank/build-job'), M = require('../../backend/services/domain/trip-bank/memory');
  assert.equal(J.DAILY.flights, C.CHECKER.flightsADay);
  const free = C.month({ searches: 100 }); near(free.checker.aDay, C.CHECKER.flightsADay);
  let last = Infinity; for (const searches of [100, 500, 810, 900, 1000, 1200, 2500]) { const m = C.month({ searches }); assert.ok(m.checker.flights <= last); last = m.checker.flights; if (m.checker.flights > 0) { assert.ok(m.quota.fits); assert.ok(m.quota.flightsLeft >= C.LIMITS.flights * C.RESERVE - 1); } }
  assert.equal(C.month({ searches: 2500 }).checker.flights, 0); assert.equal(C.month({ searches: 2500 }).quota.fits, false);
  // The same month through the job's own rule: day 15 of 30, customers at the calculator's rate, the calendar already done.
  const day = M.DAY, a = 900 * C.SEARCH.v55.flights * C.SEARCH.change.flights / 30, u = { start: 0, end: 30 * day, limit: 10000, used: a * 15 + C.CALENDAR, purposes: { calendar: { used: C.CALENDAR, limit: 1090 } } };
  near(J.monthShare(u, 15 * day, a).aDay, (10000 * (1 - C.RESERVE) - a * 30 - 1090) / 15, 2);
});
test('hotel bookings: 5,000 rate searches for each, and no booking means every request may be billed', () => {
  const none = C.month({ searches: 810, bookings: 0 }), two = C.month({ searches: 810, bookings: 2 }); near(none.hotels.billedUsd, none.requests.stays * C.PRICES.hotelPerRequest); assert.equal(two.hotels.billedUsd, 0); assert.equal(none.hotels.bookingsNeeded, Math.ceil(none.requests.stays / 5000));
});
test('a most-extra-spend limit is kept by checking less, never by going over', () => {
  for (const spend of [1, 2, 3, 15]) { const m = C.month({ searches: 300, spend }); assert.ok(m.extra.usdListPrice <= spend + 0.01, `${m.extra.usdListPrice} over ${spend}`); } assert.ok(C.month({ searches: 300, spend: 2 }).checker.flights < C.month({ searches: 300 }).checker.flights);
});
test('the command prints one line for each traffic size', () => {
  const lines = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n'); assert.equal(lines.length, 1 + C.TRAFFIC.length); assert.match(lines.at(-1), /no: /); assert.equal(execFileSync(process.execPath, [file, '--searches', '700'], { encoding: 'utf8' }).trim().split('\n').length, 2);
});
