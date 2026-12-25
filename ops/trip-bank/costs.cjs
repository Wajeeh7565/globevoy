'use strict';
// GV-TRIP-BANK-PROD-001: monthly cost of the trip bank, from the use measured in the live tests and the public prices of 25 December 2026.
// No network. node ops/trip-bank/costs.cjs --searches 1000 --percent 10
//   --searches  eligible Toronto searches a month (one adult, C$2,500 or more, whole month)
//   --percent   share of them that gets the bank
const DAYS = 365.25 / 12;
const PRICES = {
  ignavPer1000: 2, // ignav.com/pricing, first 100,000 a month
  // Nuitee: rate searches are free up to 5,000 for each booking; above that they "may be billed", no price published.
  // Their published flight surcharge, EUR 0.005 a search, is used as a stand-in for a bad case. EUR 1 = US$1.17 is an assumption.
  hotelBadCase: 0.005 * 1.17, hotelFreePerBooking: 5000,
  lambdaGbSecond: 0.0000166667, lambdaPerMillion: 0.2, metric: 0.3, alarm: 0.1, secret: 0.4, logsGb: 0.5, s3Put: 0.000005, s3Get: 0.0000004, dynamoWrite: 0.000000625,
};
// Measured: live builds of 22 and 23 December (400 and 347 flight, 241 and 413 hotel requests); the larger of each is used.
const BUILD = { flights: 400, hotels: 413, seconds: 2532, memoryGb: 2, calls: 12 };
// Measured: 30 eligible live pairs, Explore clicked every time.
const SEARCH = { v55: { flights: 13.67, hotels: 6.2 }, bank: { flights: 12.3, hotels: 8.2 } };
// The bank of 23 December: 73 dated trips use 187 different flights and 102 different stays (the refresh of 'adaptive').
const HOLD_HOURS = 36;
const STRATEGIES = {
  daily: { label: 'every day, full build', builds: DAYS, covered: 1, status: 'built' },
  adaptive: { label: 'full build every second day, the same trips checked again in between', builds: DAYS / 2, refresh: { flights: 187, hotels: 102, builds: DAYS / 2 }, covered: 1, status: 'not built' },
  alternate: { label: 'full build every second day', builds: DAYS / 2, covered: HOLD_HOURS / 48, status: 'schedule change only' },
  threeAWeek: { label: 'three full builds a week', builds: 3 * DAYS / 7, covered: 3 * HOLD_HOURS / 168, status: 'schedule change only' },
  weekly: { label: 'one full build a week', builds: DAYS / 7, covered: HOLD_HOURS / 168, status: 'schedule change only' },
};
// Refreshing the fare calendar weekly at its size of December; without it the builder stops when the prices are 30 days old.
const CALENDAR = { flights: 2100 };

function month(strategy, { searches = 0, percent = 0 } = {}) {
  const s = STRATEGIES[strategy]; if (!s) throw Error('unknown strategy ' + strategy);
  const again = s.refresh || { flights: 0, hotels: 0, builds: 0 }, banked = searches * percent / 100 * s.covered;
  const flights = { build: s.builds * BUILD.flights + again.builds * again.flights, calendar: CALENDAR.flights, searches: searches * SEARCH.v55.flights + banked * (SEARCH.bank.flights - SEARCH.v55.flights), searchChange: banked * (SEARCH.bank.flights - SEARCH.v55.flights) };
  const hotels = { build: s.builds * BUILD.hotels + again.builds * again.hotels, searches: searches * SEARCH.v55.hotels + banked * (SEARCH.bank.hotels - SEARCH.v55.hotels), searchChange: banked * (SEARCH.bank.hotels - SEARCH.v55.hotels) };
  const runs = s.builds + again.builds * 0.36, awsNoFree = runs * BUILD.seconds * BUILD.memoryGb * PRICES.lambdaGbSecond + DAYS * BUILD.calls * PRICES.lambdaPerMillion / 1e6 + 15 * PRICES.metric + 4 * PRICES.alarm + PRICES.secret + 0.1 * PRICES.logsGb
    + (runs * 100 * PRICES.s3Put) + (searches * 2 * PRICES.s3Get) + (flights.build + hotels.build) * 8 * PRICES.dynamoWrite;
  const extraFlights = flights.build + flights.calendar + flights.searchChange, extraHotels = hotels.build + hotels.searchChange;
  return { strategy, covered: s.covered, status: s.status, flights, hotels, banked, extraFlights, extraHotels,
    usd: { buildFlights: flights.build / 1000 * PRICES.ignavPer1000, calendar: flights.calendar / 1000 * PRICES.ignavPer1000, searchChange: flights.searchChange / 1000 * PRICES.ignavPer1000, aws: awsNoFree, hotelsBadCase: extraHotels * PRICES.hotelBadCase,
      expected: extraFlights / 1000 * PRICES.ignavPer1000 + awsNoFree, badCase: extraFlights / 1000 * PRICES.ignavPer1000 + awsNoFree + extraHotels * PRICES.hotelBadCase },
    bookingsForFreeHotels: Math.ceil(extraHotels / PRICES.hotelFreePerBooking) };
}

if (require.main === module) {
  const arg = (name, d) => { const i = process.argv.indexOf('--' + name); return i < 0 ? d : Number(process.argv[i + 1]); }, use = { searches: arg('searches', 0), percent: arg('percent', 0) };
  for (const k of Object.keys(STRATEGIES)) { const m = month(k, use), f = (x, d = 0) => x.toFixed(d);
    console.log([k.padEnd(10), 'hours with a bank ' + f(m.covered * 100) + '%', 'extra flight requests ' + f(m.extraFlights), 'extra hotel requests ' + f(m.extraHotels), 'expected US$' + f(m.usd.expected, 2), 'if hotels are billed US$' + f(m.usd.badCase, 2), 'bookings that keep hotels free ' + m.bookingsForFreeHotels, m.status].join(' | ')); if (process.argv.includes('--detail')) console.log(JSON.stringify(m)); }
}
module.exports = { month, STRATEGIES, BUILD, SEARCH, PRICES, CALENDAR };
