#!/usr/bin/env node
'use strict';
// GV-TRIP-BANK-PROD-002: what a month costs, and how many supplier requests it needs. No network, no private number: traffic is an input.
//
//   node ops/trip-bank/costs.cjs                       the table for 100 ... 10,000 searches a month
//   node ops/trip-bank/costs.cjs --searches 1500 --bookings 1 --clicks 0.3
//   other inputs: --checker 75 (flight requests a day, at most)  --flight-limit 10000  --hotel-limit 6000  --flight-price 2 (US$ per 1,000)
//                 --hotel-price 0.00585 (US$ a request beyond the free ones, NOT published)  --spend 25 (most US$ a month extra)
//
// Where every number comes from:
//   PUBLISHED  a public price page, read on 25 December 2026
//   MEASURED   counted on the live site or in the live comparisons
//   SIMULATED  from ops/trip-bank/benchmark
//   ASSUMED    nobody has told us; the calculator shows what changes when it is wrong
(function (root) {
  const DAYS = 365.25 / 12;
  const PRICES = {
    flightPer1000: 2,          // PUBLISHED  ignav.com/pricing, first 100,000 a month; a request without a result is billed too
    hotelPerRequest: 0.00585,  // ASSUMED    Nuitee says excess "may be billed" and gives no price; their flight surcharge (EUR 0.005) stands in
    hotelFreePerBooking: 5000, // PUBLISHED  docs.nuitee.com, API pricing and usage costs: 5,000 rate searches for each booking
    lambdaGbSecond: 0.0000166667, lambdaPerMillion: 0.2, lambdaFreeGbSeconds: 400000, // PUBLISHED AWS; the free part never ends
    dynamoWritePerMillion: 0.625, dynamoReadPerMillion: 0.125, // PUBLISHED AWS, on demand
    metric: 0.3, alarm: 0.1, logsGb: 0.5, s3GetPer1000: 0.0004, // PUBLISHED AWS; ten metrics and ten alarms are free
  };
  // One customer search, everything included: page, retries, Explore More clicks.
  const SEARCH = {
    v55: { flights: 8.3, stays: 4.8, seconds: 12.4 },      // MEASURED   the live site, December 2026; seconds SIMULATED
    // With the bank, as a share of V55. Flights and stays MEASURED in the live tests of the first bank (50 pairs, an Explore click on every
    // page); the benchmark says 0.88 and 1.43. More stays, because more trips are shown and more of them have two cities. Seconds SIMULATED.
    change: { flights: 0.93, stays: 1.3, seconds: 0.8 },
    click: { flights: 2.8, stays: 1.7 },                   // SIMULATED  one Explore More price check
  };
  // The checker: at most this a day; each flight request goes with so many hotel requests. SIMULATED on recorded data: a run waits 30 to 52
  // seconds for suppliers, computes up to 18, uses under 650 MB, and writes 25 rows; rounded up here, and reads are taken as 24 MB a run.
  const CHECKER = { flightsADay: 75, staysPerFlight: 0.75, runsADay: 6, secondsARun: 120, memoryGb: 1769 / 1024, reads: 6000, writes: 60 };
  const CALENDAR = 1050; // MEASURED  the price calendar V55 already pays for, requests a month
  const RESERVE = 0.05;  // the checker leaves this much of the month unused (build-job.js)
  const LIMITS = { flights: 10000, stays: 6000 }; // GlobeVoy's own limits in the spending guard today
  const TRAFFIC = [100, 500, 810, 1000, 2500, 5000, 10000];

  function month(input = {}) {
    const o = { searches: 810, clicks: 0.3, bookings: 0, checker: CHECKER.flightsADay, flightLimit: LIMITS.flights, hotelLimit: LIMITS.stays, flightPrice: PRICES.flightPer1000, hotelPrice: PRICES.hotelPerRequest, calendar: CALENDAR, spend: Infinity, ...input };
    const of = (kind, n) => o.searches * SEARCH.v55[kind] * n, now = { flights: of('flights', 1), stays: of('stays', 1) }, then = { flights: of('flights', SEARCH.change.flights), stays: of('stays', SEARCH.change.stays) };
    // The checker gets what customers and the calendar leave (build-job.js monthShare), never more than its daily number.
    const room = { flights: o.flightLimit * (1 - RESERVE) - then.flights - o.calendar, stays: o.hotelLimit * (1 - RESERVE) - then.stays };
    const aws = checkerShare => {
      const runs = CHECKER.runsADay * DAYS * (checkerShare > 0 ? 1 : 0), gb = { checker: runs * CHECKER.secondsARun * CHECKER.memoryGb * Math.max(0.3, checkerShare), now: o.searches * SEARCH.v55.seconds * CHECKER.memoryGb, then: o.searches * SEARCH.v55.seconds * SEARCH.change.seconds * CHECKER.memoryGb };
      const compute = x => x * PRICES.lambdaGbSecond, beyond = x => Math.max(0, x - PRICES.lambdaFreeGbSeconds) * PRICES.lambdaGbSecond;
      const storage = (runs * CHECKER.reads + o.searches * 60) * PRICES.dynamoReadPerMillion / 1e6 + (runs * CHECKER.writes + o.searches * 12) * PRICES.dynamoWritePerMillion / 1e6 + runs * 90 * PRICES.s3GetPer1000 / 1000;
      const watching = runs ? 2 * PRICES.metric + 2 * PRICES.alarm + 0.02 * PRICES.logsGb : 0;
      return { lambda: compute(gb.checker + gb.then - gb.now), storage, watching, listPrice: Math.max(0, compute(gb.checker + gb.then - gb.now)) + storage + watching, afterFree: Math.max(0, beyond(gb.checker + gb.then) - beyond(gb.now)) + storage, gbSeconds: gb.checker + gb.then, siteNow: compute(gb.now), siteNowAfterFree: beyond(gb.now) };
    };
    const most = Math.max(0, Math.min(o.checker * DAYS, room.flights, room.stays / CHECKER.staysPerFlight)), cost = f => (f + then.flights - now.flights) / 1000 * o.flightPrice + aws(f / (CHECKER.flightsADay * DAYS)).listPrice;
    let flights = most; if (cost(most) > o.spend) { let lo = 0, hi = most; for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (cost(mid) > o.spend) hi = mid; else lo = mid; } flights = lo; }
    const checker = { flights, stays: flights * CHECKER.staysPerFlight, aDay: flights / DAYS }, A = aws(flights / (CHECKER.flightsADay * DAYS));
    const explore = { flights: o.searches * o.clicks * SEARCH.click.flights, stays: o.searches * o.clicks * SEARCH.click.stays };
    const total = { flights: then.flights + o.calendar + checker.flights, stays: then.stays + checker.stays }, before = { flights: now.flights + o.calendar, stays: now.stays };
    const free = o.bookings * PRICES.hotelFreePerBooking, billed = n => Math.max(0, n - free) * o.hotelPrice, usd = n => n / 1000 * o.flightPrice;
    return {
      searches: o.searches, bookings: o.bookings,
      v55: { flights: before.flights, stays: before.stays, usd: usd(before.flights) + A.siteNowAfterFree, usdIfHotelsBilled: usd(before.flights) + A.siteNowAfterFree + billed(before.stays) },
      requests: { search: then.flights - explore.flights, explore: explore.flights, calendar: o.calendar, checker: checker.flights, flights: total.flights, stays: total.stays, searchStays: then.stays - explore.stays, exploreStays: explore.stays, checkerStays: checker.stays },
      checker, aws: A,
      extra: { flights: total.flights - before.flights, stays: total.stays - before.stays, flightsUsd: usd(total.flights - before.flights), awsUsd: A.afterFree, awsListPrice: A.listPrice, usd: usd(total.flights - before.flights) + A.afterFree, usdListPrice: usd(total.flights - before.flights) + A.listPrice, hotelsUsd: billed(total.stays) - billed(before.stays) },
      total: { usd: usd(total.flights) + A.siteNowAfterFree + A.afterFree, usdIfHotelsBilled: usd(total.flights) + A.siteNowAfterFree + A.afterFree + billed(total.stays) },
      quota: { flightsNeeded: total.flights / (1 - RESERVE), staysNeeded: total.stays / (1 - RESERVE), flightsLeft: o.flightLimit - total.flights, staysLeft: o.hotelLimit - total.stays, fits: total.flights <= o.flightLimit && total.stays <= o.hotelLimit, fullChecker: (then.flights + o.calendar + CHECKER.flightsADay * DAYS) / (1 - RESERVE), fullCheckerStays: (then.stays + CHECKER.flightsADay * DAYS * CHECKER.staysPerFlight) / (1 - RESERVE) },
      hotels: { bookingsNeeded: Math.ceil(total.stays / PRICES.hotelFreePerBooking), bookingsNeededNow: Math.ceil(before.stays / PRICES.hotelFreePerBooking), conversion: Math.ceil(total.stays / PRICES.hotelFreePerBooking) / Math.max(1, o.searches), billedUsd: billed(total.stays) },
    };
  }

  const api = { month, PRICES, SEARCH, CHECKER, CALENDAR, LIMITS, RESERVE, TRAFFIC, DAYS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TripBankCosts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

if (typeof require !== 'undefined' && require.main === module) {
  const C = module.exports, arg = n => { const i = process.argv.indexOf('--' + n); if (i < 0) return undefined; const v = Number(process.argv[i + 1]); if (!(v >= 0)) throw Error(`--${n} needs a number`); return v; };
  const names = { searches: 'searches', clicks: 'clicks', bookings: 'bookings', checker: 'checker', flightLimit: 'flight-limit', hotelLimit: 'hotel-limit', flightPrice: 'flight-price', hotelPrice: 'hotel-price', spend: 'spend' };
  const given = Object.fromEntries(Object.entries(names).map(([k, n]) => [k, arg(n)]).filter(([, v]) => v !== undefined)), n = (x, w = 7) => Math.round(x).toLocaleString('en-US').padStart(w), d = (x, w = 7) => x.toFixed(2).padStart(w);
  console.log('searches | V55 flights hotels   US$ | search explore calendar checker = flights  hotels | extra US$ (AWS list price)  total US$ | bookings needed | fits today\'s limits');
  for (const s of given.searches !== undefined ? [given.searches] : C.TRAFFIC) { const m = C.month({ ...given, searches: s });
    console.log([n(s, 8), n(m.v55.flights, 11) + n(m.v55.stays) + d(m.v55.usd), n(m.requests.search) + n(m.requests.explore, 8) + n(m.requests.calendar, 9) + n(m.requests.checker, 8) + n(m.requests.flights, 10) + n(m.requests.stays, 8), d(m.extra.usd, 9) + ' (' + d(m.extra.usdListPrice, 5) + ')' + d(m.total.usd, 20), n(m.hotels.bookingsNeeded, 15), m.quota.fits ? 'yes' : `no: ${n(m.quota.flightsNeeded, 0)} flights, ${n(m.quota.staysNeeded, 0)} hotels`].join(' | ')); }
}
