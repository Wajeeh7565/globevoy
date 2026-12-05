'use strict';

// Small, manually reviewed public announcement extracts. Each series is one directed operating flight.
// The bounded winter window for year-round routes is an analysis cutoff, not an announced end.
const sources = [
  { id: 'ac-summer', observedOn: '2026-12-04', confidence: 'airline-announcement', url: 'https://www.aircanada.com/media/ready-for-take-off-air-canada-expands-global-reach-with-new-routes-and-flights-to-asia-europe-and-latin-america/' },
  { id: 'ac-winter', observedOn: '2026-12-04', confidence: 'airline-announcement', url: 'https://www.aircanada.com/media/more-global-choices-more-cities-more-sunshine-next-winter-air-canada-adds-quito-more-europe-year-round-and-resumes-calgary-mexico-routes/' },
  { id: 'ac-sun', observedOn: '2026-12-04', confidence: 'airline-announcement', url: 'https://www.aircanada.com/media/air-canada-brings-the-sun-next-winter-new-flights-to-the-canary-islands-plus-more-vacation-options-from-coast-to-coast/' },
  { id: 'porter', observedOn: '2026-12-04', confidence: 'airline-route-list', url: 'https://www.flyporter.com/en-us/about-porter/who-we-are/porter-and-embraer/1000' },
  { id: 'cle', observedOn: '2026-12-04', confidence: 'airport-route-list', url: 'https://www.clevelandairport.com/flight-info/airlines/air-canada' },
  { id: 'pearson', observedOn: '2026-12-04', confidence: 'airport-route-list', url: 'https://www.torontopearson.com/en/airlines' },
];

// Airport locations are separate from V2 fare-market codes. Coordinates are approximate for great-circle distance.
const timedAirports = [
  ['YYZ','YTO','America/Toronto',43.68,-79.63], ['YTZ','YTO','America/Toronto',43.63,-79.40],
  ['YUL','YUL','America/Toronto',45.47,-73.74], ['YHU','YUL','America/Toronto',45.52,-73.42],
  ['CLE','CLE','America/New_York',41.41,-81.85], ['ORD','CHI','America/Chicago',41.98,-87.90],
  ['BNA','BNA','America/Chicago',36.12,-86.68], ['OSL','OSL','Europe/Oslo',60.19,11.10],
  ['SNN','SNN','Europe/Dublin',52.70,-8.92], ['NCE','NCE','Europe/Paris',43.66,7.22],
  ['MAN','MAN','Europe/London',53.35,-2.28], ['CPH','CPH','Europe/Copenhagen',55.62,12.66],
  ['UIO','UIO','America/Guayaquil',-0.13,-78.36], ['MID','MID','America/Merida',20.94,-89.66],
  ['RTB','RTB','America/Tegucigalpa',16.32,-86.52], ['PVG','PVG','Asia/Shanghai',31.14,121.81],
  ['GUA','GUA','America/Guatemala',14.58,-90.53], ['TFS','TCI','Atlantic/Canary',28.04,-16.57],
].map(([code, city, timezone, latitude, longitude]) => ({ code, city, timezone, latitude, longitude,
  countryCode: { YYZ: 'CA', YTZ: 'CA', YUL: 'CA', YHU: 'CA', CLE: 'US', ORD: 'US', BNA: 'US', OSL: 'NO',
    SNN: 'IE', NCE: 'FR', MAN: 'GB', CPH: 'DK', UIO: 'EC', MID: 'MX', RTB: 'HN', PVG: 'CN', GUA: 'GT', TFS: 'ES' }[code] }));
const pearsonRoutes = [
  ['YYC','YYC','America/Edmonton','CA',187], ['YEG','YEA','America/Edmonton','CA',105],
  ['YHZ','YHZ','America/Halifax','CA',118], ['YUL','YUL','America/Toronto','CA',154],
  ['ATL','ATL','America/New_York','US',30], ['AUS','AUS','America/Chicago','US',13],
  ['BOS','BOS','America/New_York','US',46], ['ORD','CHI','America/Chicago','US',119],
  ['CLE','CLE','America/New_York','US',13], ['AMS','AMS','Europe/Amsterdam','NL',25],
  ['ATH','ATH','Europe/Athens','GR',12], ['BCN','BCN','Europe/Madrid','ES',7],
  ['AUH','AUH','Asia/Dubai','AE',7], ['ADD','ADD','Africa/Addis_Ababa','ET',7],
  ['PEK','BJS','Asia/Shanghai','CN',4], ['BOG','BOG','America/Bogota','CO',18],
].map(([code, city, timezone, countryCode, weeklyFrequency]) => ({ code, city, timezone, countryCode, weeklyFrequency }));
const airports = [...timedAirports, ...pearsonRoutes.filter(a => !timedAirports.some(b => a.code === b.code))
  .map(({ weeklyFrequency, ...airport }) => airport)];

const series = [
  ['ac-winter','960','YYZ','UIO','17:55','00:10',1,[6],'2026-12-05','2027-03-20','B788'],
  ['ac-winter','961','UIO','YYZ','09:00','15:10',0,[0],'2026-12-06','2027-03-21','B788'],
  ['ac-winter','962','YUL','UIO','17:40','00:10',1,[3,5,0],'2026-12-04','2027-03-26','B788'],
  ['ac-winter','963','UIO','YUL','09:00','15:15',0,[1,4,6],'2026-12-05','2027-03-27','B788'],
  ['ac-winter','908','YYZ','MAN','21:00','09:00',1,[1,3,5,0],'2026-10-25','2027-03-27','A21N'],
  ['ac-winter','909','MAN','YYZ','12:00','15:05',0,[1,2,4,6],'2026-10-26','2027-03-27','A21N'],
  ['ac-winter','828','YYZ','CPH','21:15','10:15',1,[2,4,6],'2026-10-27','2027-03-27','A21N'],
  ['ac-winter','829','CPH','YYZ','11:45','14:45',0,[3,5,0],'2026-10-28','2027-03-27','A21N'],
  ['ac-summer','940','YYZ','OSL','21:30','11:15',1,[1,3,5,0],'2027-06-02','2027-10-10'],
  ['ac-summer','941','OSL','YYZ','12:30','14:40',0,[1,2,4,6],'2027-06-03','2027-10-11'],
  ['ac-summer','968','YYZ','SNN','21:30','09:05',1,[2,4,6],'2027-06-10','2027-10-02','A21N'],
  ['ac-summer','969','SNN','YYZ','10:20','12:35',0,[3,5,0],'2027-06-11','2027-10-03','A21N'],
  ['ac-summer','964','YYZ','NCE','19:30','09:40',1,[3,6],'2027-06-16','2027-10-23','A333'],
  ['ac-summer','965','NCE','YYZ','11:10','14:30',0,[3,6],'2027-06-16','2027-10-23','A333'],
].map(([source, number, from, to, depart, arrive, arrivalDayOffset, days, start, end, aircraft]) =>
  ({ kind: 'published', source, operator: 'AC', number, marketing: ['AC' + number], from, to, depart, arrive, arrivalDayOffset, days, start, end, aircraft }));

const routeOnly = [
  ['ac-sun','YYZ','MID','AC'], ['ac-sun','YYZ','RTB','AC'], ['ac-sun','YYZ','TFS','AC'],
  ['ac-summer','YYZ','PVG','AC'], ['ac-summer','YYZ','GUA','AC'],
  ['porter','YYZ','YHU','PD'], ['porter','YTZ','YHU','PD'], ['porter','YTZ','ORD','PD'], ['porter','YTZ','BNA','PD'],
  ['cle','CLE','YYZ','AC'],
].map(([source, from, to, publishedAirline]) => ({ kind: 'published-route', source, from, to, publishedAirline, stops: 0 }));

// The airport publishes these aggregates without a dated service window or operator-flight keys.
// Keep them as reference evidence. They cannot be expanded, combined with timed counts or codeshare-deduplicated.
const reference = pearsonRoutes.map(a => ({ kind: 'published-route', source: 'pearson', from: 'YYZ', to: a.code,
  publishedWeeklyFrequency: a.weeklyFrequency, publishedFrequencyWindow: null }));
module.exports = { sources, airports, evidence: [...series, ...routeOnly, ...reference],
  from: '2026-12-04', to: '2027-10-31', asOf: '2026-12-04T20:00:00Z' };
