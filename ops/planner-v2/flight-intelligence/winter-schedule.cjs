'use strict';

// Dated timetable excerpts, incomplete market coverage, as observed December 4.
const asOf = '2026-12-04T08:00:00Z';
const airports = [
  { code: 'YYZ', city: 'YTO', timezone: 'America/Toronto', countryCode: 'CA' },
  { code: 'FLL', city: 'FLL', timezone: 'America/New_York', countryCode: 'US' },
  { code: 'LIS', city: 'LIS', timezone: 'Europe/Lisbon', countryCode: 'PT' },
  { code: 'OPO', city: 'OPO', timezone: 'Europe/Lisbon', countryCode: 'PT' },
  { code: 'BCN', city: 'BCN', timezone: 'Europe/Madrid', countryCode: 'ES' },
  { code: 'CMN', city: 'CMN', timezone: 'Africa/Casablanca', countryCode: 'MA', offsetOverrides: [
    { source: 'morocco-legal-gmt', fromUtc: '2026-09-20T01:00:00Z', untilUtc: '2027-02-01T00:00:00Z', offsetMinutes: 0 },
  ] },
];
const excerpts = [
  ['AC1022','YYZ','FLL','07:25','10:52',0,[12,13,14,15,16]],
  ['AC1024','YYZ','FLL','12:05','15:26',0,[12,13,14,15,16]],
  ['WS1110','YYZ','FLL','09:20','12:50',0,[12,13,15,16]],
  ['AC1027','FLL','YYZ','16:25','19:35',0,[14,15,18,20,21,22]],
  ['AT211','YYZ','CMN','21:25','09:45',1,[11]],
  ['AT982','CMN','LIS','15:25','16:55',0,[17,18,19,20,21]],
  ['TP258','YYZ','LIS','17:30','05:50',1,[12,14]],
  ['TP258','YYZ','LIS','17:25','05:45',1,[16,17]],
  ['TP262','YYZ','LIS','22:45','11:05',1,[17]],
  ['TP257','LIS','YYZ','10:55','14:40',0,[23]],
  ['TS764','YYZ','OPO','19:10','07:05',1,[13,15]],
  ['TS765','OPO','YYZ','08:50','12:05',0,[23,30]],
  ['TP1030','LIS','BCN','07:10','10:05',0,[18,19,20,21,22,23]],
  ['TP1928','LIS','OPO','14:00','15:00',0,[18]],
];
const sources = [...new Set(excerpts.map(([code]) => code))].map(id => ({
  id, observedOn: asOf.slice(0, 10), confidence: 'public-timetable-secondary-incomplete',
  url: 'https://www.flight.info/' + id,
}));
sources.push({ id: 'morocco-legal-gmt', observedOn: asOf.slice(0, 10), confidence: 'primary-government',
  url: 'https://www.cg.gov.ma/en/node/13036' });
const evidence = excerpts.flatMap(([code, from, to, depart, arrive, arrivalDayOffset, days]) => days.map(day => {
  const date = '2027-01-' + day;
  return { kind: 'published', source: code, operator: code.slice(0, 2), number: code.slice(2),
    from, to, start: date, end: date, days: [new Date(date + 'T00:00Z').getUTCDay()], depart, arrive, arrivalDayOffset, stops: 0 };
}));
module.exports = { asOf, airports, sources, evidence, from: '2027-01-11', to: '2027-01-30' };
