'use strict';

const crypto = require('node:crypto');
const manifest = require('./airports-657.json');
const { planWindows } = require('../../backend/services/domain/schedules/schedule-collector');

const SCENARIOS = {
  5000: { label: 'RapidAPI Pro', usd: 8, weeksPerMonth: 24, routeStats: 60 },
  15000: { label: 'API.Market Pro 2', usd: 15, weeksPerMonth: 72, routeStats: 144 },
  40000: { label: 'Direct Starter comparison', usd: 19, weeksPerMonth: 192, routeStats: 336 }
};
const ANCHORS = {
  Africa: ['ADD', 'JNB'],
  Asia: ['SIN', 'DXB'],
  Europe: ['LHR', 'CDG'],
  'North America': ['YYZ', 'ATL'],
  Oceania: ['SYD', 'AKL'],
  'South America': ['GRU', 'BOG']
};
// Order the largest regional panels explicitly so a small budget doesn't select hubs alphabetically.
const HUB_PRIORITY = {
  Africa: ['CAI', 'NBO', 'CMN', 'CPT', 'ACC', 'LOS', 'DAR', 'DSS', 'TUN', 'KGL', 'WDH', 'LUN'],
  Asia: ['HND', 'HKG', 'ICN', 'DEL', 'BKK', 'DOH', 'KUL', 'TPE', 'MNL', 'CGK', 'PVG', 'BOM', 'PEK', 'NRT', 'AUH', 'HAN', 'DAC', 'LHE'],
  Europe: ['AMS', 'FRA', 'MAD', 'LIS', 'FCO', 'MUC', 'VIE', 'CPH', 'ZRH', 'ATH', 'HEL', 'KEF'],
  'North America': ['JFK', 'LAX', 'ORD', 'MEX', 'YVR', 'MIA', 'DFW', 'SFO', 'IAD', 'SEA', 'PTY', 'YUL', 'IAH', 'SJU'],
  Oceania: ['MEL', 'BNE', 'PER', 'NAN', 'PPT', 'CHC', 'WLG', 'ADL', 'CNS', 'POM', 'NOU', 'HIR'],
  'South America': ['SCL', 'LIM', 'EZE', 'GIG', 'UIO', 'MDE', 'BSB', 'MVD', 'GYE', 'VVI', 'REC', 'ASU']
};
const REGIONAL_HUBS = new Set(('IST CAI CMN NBO CPT ACC LOS DSS TUN DAR MPM LUN WDH HKG HND NRT ICN TPE BKK KUL MNL CGK DEL BOM DOH AUH RUH AMM MCT TBS KTM DAC SGN HAN KIX PVG PEK CAN CTU UBN CMB MLE ARN OSL CPH HEL AMS FRA MUC ZRH CDG MAD BCN LIS FCO VIE PRG WAW ATH KEF DUB MAN BRU HEL JFK EWR IAD ORD DFW MIA IAH SFO LAX SEA YVR YUL YYC MEX CUN PTY SJO GUA SAL SJU BGI NAS EZE SCL LIM UIO GYE MVD ASU VVI BSB GIG REC FOR MAO BEL MDE CTG MEL BNE PER ADL CNS DRW NAN PPT NOU POM HIR APW WLG CHC').split(' '));
const UNIT = { fids: 2, routes: 6, feedStatus: 0, feedAirports: 0 };
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const REGION_ORDER = Object.keys(ANCHORS);
const hubWeight = row => REGIONAL_HUBS.has(row.iata) ? 4 : row.roles.includes('origin') ? 3 :
  row.roles.includes('regional-onward') ? 2 : row.roles.includes('gateway') ? 1 : 0;

function checkedManifest(source = manifest) {
  if (source.length !== 657 || new Set(source.map(a => a.iata)).size !== 657 ||
      new Set(source.map(a => a.icao)).size !== 657 ||
      !source.every(a => /^[A-Z]{3}$/.test(a.iata) && /^[A-Z]{4}$/.test(a.icao) && REGION_ORDER.includes(a.region))) {
    throw new Error('Invalid or duplicate physical airport manifest');
  }
  const byAirport = new Map(source.map(a => [a.iata, a]));
  for (const [region, codes] of Object.entries(ANCHORS)) {
    for (const code of codes) if (byAirport.get(code)?.region !== region) throw new Error('Regional anchor missing from manifest: ' + code);
  }
  return byAirport;
}

function monthsFrom(start, count) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(start) || !Number.isSafeInteger(count) || count < 1 || count > 6) {
    throw new Error('Specify a valid starting month and one to six sampled months');
  }
  const t = new Date(start + '-01T00:00:00Z');
  return Array.from({ length: count }, (_, index) => {
    const iso = t.toISOString().slice(0, 10);
    const offset = (8 - t.getUTCDay()) % 7 + 7;
    const from = new Date(t.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
    const to = new Date(t.getTime() + (offset + 6) * 86_400_000).toISOString().slice(0, 10);
    t.setUTCMonth(t.getUTCMonth() + 1);
    return { month: iso.slice(0, 7), from, to, offset: index };
  });
}

function makePlan({ units = 5000, start, count = 6, rotation = 0, routeDate, windowHours = 12, reuseAirportMonths = [] } = {}) {
  const scenario = SCENARIOS[units];
  if (!scenario || ![12, 24].includes(windowHours) || !Number.isSafeInteger(rotation) || rotation < 0) throw new Error('Invalid collection scenario');
  if (routeDate && (!/^\d{4}-\d{2}-\d{2}$/.test(routeDate) || !Number.isFinite(Date.parse(routeDate)) ||
    new Date(routeDate).toISOString().slice(0, 10) !== routeDate)) throw new Error('Invalid historical route-statistics date');
  const byAirport = checkedManifest();
  const months = monthsFrom(start, count);
  const weeks = [];
  const pilot = new Set();
  const routeCandidates = new Set();
  const regionRows = new Map();
  for (const region of REGION_ORDER) {
    const anchor = ANCHORS[region].map(code => byAirport.get(code));
    const priority = new Map(HUB_PRIORITY[region].map((iata, index) => [iata, index]));
    const rank = row => priority.get(row.iata) ?? Number.MAX_SAFE_INTEGER;
    const peers = [...byAirport.values()].filter(a => a.region === region && !ANCHORS[region].includes(a.iata))
      .sort((a, b) => rank(a) - rank(b) || hubWeight(b) - hubWeight(a) || a.iata.localeCompare(b.iata));
    const slots = scenario.weeksPerMonth / REGION_ORDER.length - anchor.length;
    for (const period of months) {
      // Sample largest markets monthly and rotate other international and regional airports.
      const offset = (rotation + period.offset) * slots;
      for (const row of [...anchor, ...Array.from({ length: slots }, (_, i) => peers[(offset + i) % peers.length])]) {
        weeks.push({ airport: row.iata, icao: row.icao, region, ...period });
      }
      if (!period.offset) pilot.add(anchor[0].iata + '|' + period.month);
    }
    regionRows.set(region, [...anchor, ...peers]);
  }
  const windowList = week => planWindows({
    airports: [{ code: week.airport, timeZone: byAirport.get(week.airport).timeZone }],
    fromDate: week.from, toDate: week.to, windowHours, maxHours: windowHours
  }).map(w => ({ ...w, region: week.region, month: week.month }));
  const reusable = new Set(reuseAirportMonths);
  const reusedWeeks = weeks.filter(w => reusable.has(w.airport + '|' + w.month) && !pilot.has(w.airport + '|' + w.month));
  const excluded = new Set(reusedWeeks.map(w => w.airport + '|' + w.month));
  const pilotWindows = weeks.filter(w => pilot.has(w.airport + '|' + w.month)).flatMap(windowList);
  const fullWindows = weeks.filter(w => !pilot.has(w.airport + '|' + w.month) && !excluded.has(w.airport + '|' + w.month)).flatMap(windowList);
  const allWindows = [...pilotWindows, ...fullWindows];
  const windowKeys = new Set();
  for (const w of allWindows) {
    if (windowKeys.has(w.key)) throw new Error('Duplicate schedule window: ' + w.key);
    windowKeys.add(w.key);
  }
  const sampledAirports = new Set(weeks.map(w => w.airport));
  // Spread route discovery to unobserved airports first, while preserving region balance.
  const routeOrder = new Map([...regionRows].map(([region, list]) => [region, [
    ...list.filter(a => !sampledAirports.has(a.iata)), ...list.filter(a => sampledAirports.has(a.iata))
  ]]));
  for (let i = 0; routeCandidates.size < scenario.routeStats; i++) {
    for (const region of REGION_ORDER) if (routeCandidates.size < scenario.routeStats && routeOrder.get(region)[i]) {
      routeCandidates.add(routeOrder.get(region)[i].icao);
    }
  }
  const routeJobs = routeDate ? [...routeCandidates].sort().map(icao => ({ icao, routeDate })) : [];
  const routeSlots = routeJobs.length;
  const expectedRequests = allWindows.length + routeSlots + 2;
  const expectedUnits = allWindows.length * UNIT.fids + routeSlots * UNIT.routes + UNIT.feedStatus + UNIT.feedAirports;
  // Retries reserve at FIDS price; metadata and historical route discovery send once per checkpoint.
  const retrySlots = Math.floor((units - expectedUnits) / UNIT.fids);
  if (retrySlots < 0) throw new Error('Planned schedule exceeds the scenario budget');
  const summary = { units, listedPlan: scenario.label, listedMonthlyUsd: scenario.usd, windowHours, months: months.map(m => m.month), rotation,
    airportsOnManifest: byAirport.size, sampledAirports: sampledAirports.size,
    byRegion: Object.fromEntries(REGION_ORDER.map(region => [region, new Set(weeks.filter(row => row.region === region).map(row => row.airport)).size])),
    airportWeeks: weeks.length, reusedAirportWeeks: reusedWeeks.length, pilotAirportWeeks: pilot.size, pilotFidsRequests: pilotWindows.length,
    pilotFidsUnits: pilotWindows.length * UNIT.fids, fidsRequests: allWindows.length,
    routeStatsRequests: routeSlots, routeStatsUnits: routeSlots * UNIT.routes,
    routeStatsAdditionalAirports: routeJobs.filter(j => !sampledAirports.has(manifest.find(a => a.icao === j.icao).iata)).length,
    preflightRequests: 2, preflightUnits: UNIT.feedStatus + UNIT.feedAirports,
    expectedRequests, expectedUnits, retrySlots, maxRequests: expectedRequests + retrySlots, maxUnits: units,
    minRequestSpacingMs: 1000, maxConcurrent: 2,
    collectionRelease: 'gv-schedule-worldwide-02-v1' };
  return { summary, pilotWindows, fullWindows, routeJobs, hash: hash({ summary, allWindows, routeJobs, reusedWeeks }) };
}

module.exports = { makePlan, checkedManifest, UNIT, SCENARIOS, ANCHORS };
