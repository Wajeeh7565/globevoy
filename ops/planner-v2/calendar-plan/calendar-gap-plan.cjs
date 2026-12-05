'use strict';
// GV-REC-V2-V49 task B: targeted Ignav calendar collection plan (dry run only; never calls a provider).
//
// Works out which directed pair-months are missing for the eligible destination markets of one origin, ranks them
// without using price, and prices the plan in requests and US dollars. One Ignav calendar request covers one
// directed physical-airport pair for one month (see ignav-calendar-source.js), so a request is a
// { from, to, month } job, exactly what calendar-collector.runScheduled would select.
//
// Evidence rules:
//   - A direction-month with a fresh calendar cell is covered and never requested.
//   - A direction-month with only Travelpayouts cached evidence is "tp-only": usable today (calibrated 1.89), so it
//     is an optional upgrade, not a gap.
//   - A direction-month with neither is a gap.
//   - Returns are never inferred from outbound evidence (no mirroring); a return month is covered only by return
//     evidence for that exact direction.
//   - When only a count of return months is known (no month list), the return months are "unknown" and listed
//     separately: they must be checked against the store when the run is built.
// Identity: the market code (for example YTO, LON) is the fare-map identity; the request uses the market's preferred
// physical airport (YYZ for Toronto, LHR for London). Multi-airport markets are flagged: only the preferred airport
// is requested.
const DEFAULT_COST_USD = 0.002;
const toRad = d => d * Math.PI / 180;
function km(a, b) {
  if (![a?.lat, a?.lon, b?.lat, b?.lon].every(Number.isFinite)) return null;
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const clamp01 = x => Math.max(0, Math.min(1, x));
const round = (x, d = 3) => Number(Number(x).toFixed(d));

// Price-free priority of one market, 0..1, with its parts so reviewers can see why.
function marketPriority(m, { neighbours = 0, scheduled = null } = {}) {
  const gw = { 'major-metro': 1, 'multi-airport': 0.9, 'single-airport': 0.6, unverified: 0.4 }[m.gatewayStrength] ?? 0.5;
  // Connectivity: a schedule source (when supplied) is direct evidence; otherwise gateway strength and group role.
  const connectivity = scheduled === true ? 1 : clamp01(gw * (m.group === 'GROUP_1' ? 1 : 0.85) + (scheduled === false ? -0.1 : 0));
  const themes = Object.values(m.themeScores || {}).filter(Number.isFinite).sort((a, b) => b - a);
  const interest = themes.length ? clamp01((themes[0] + (themes[1] ?? themes[0])) / 10) : 0.4;
  const hotel = clamp01(Math.log1p(Number(m.hotelGood3to4) || 0) / Math.log1p(50));
  const multiCity = clamp01(0.5 * (Number.isFinite(m.readinessScore) ? m.readinessScore / 100 : 0.4) + 0.5 * Math.min(1, neighbours / 10));
  const score = 0.3 * connectivity + 0.25 * interest + 0.2 * hotel + 0.25 * multiCity;
  return { score: round(score), parts: { connectivity: round(connectivity), interest: round(interest), hotel: round(hotel), multiCity: round(multiCity), neighbours } };
}

// Other eligible markets within reach for a multi-city trip (great-circle 150-1,500 km, compatible clusters).
function neighbourMap(markets, { minKm = 150, maxKm = 1500 } = {}) {
  const out = new Map();
  for (const a of markets) {
    const list = [];
    for (const b of markets) {
      if (a.market === b.market) continue;
      const d = km(a, b);
      if (d == null || d < minKm || d > maxKm) continue;
      if (a.regionCluster && b.regionCluster && a.compatibleClusters?.length && !a.compatibleClusters.includes(b.regionCluster) && a.regionCluster !== b.regionCluster) continue;
      list.push({ market: b.market, km: Math.round(d) });
    }
    out.set(a.market, list.sort((x, y) => x.km - y.km));
  }
  return out;
}

// evidence: {
//   tpOut: Map(market -> Set(month)),           Travelpayouts outbound months (market code or an alias airport)
//   tpRet: Map(market -> Set(month)) | null,    Travelpayouts return months, when the month list is known
//   tpRetCount: Map(market -> n) | null,        only a count of return months (horizon-wide)
//   tpOutCount: Map(market -> n) | null,        horizon-wide outbound month count (classifies the market's status
//                                               when tpOut covers only part of the horizon)
//   calendar: Map('FROM>TO' -> Map(month -> { cells, newestObservedAt })),  physical airports
//   scheduled: Set(airport) | null              airports with scheduled service from the origin (optional)
// }
function buildPlan({ origin, originAirport, markets, evidence, months, nowMs, costPerRequestUsd = DEFAULT_COST_USD, freshDays = 7, intercity = {} }) {
  if (!origin || !originAirport || !Array.isArray(markets) || !Array.isArray(months) || !months.length) throw Error('origin, originAirport, markets and months are required');
  const fresh = (cal, from, to, month) => {
    const e = cal?.get(from + '>' + to)?.get(month);
    return !!e && e.cells > 0 && Number.isFinite(Date.parse(e.newestObservedAt)) && nowMs - Date.parse(e.newestObservedAt) <= freshDays * 86400000;
  };
  const dests = markets.filter(m => m.market !== origin);
  const neigh = neighbourMap(dests);
  const jobs = [], unknown = [], perMarket = [];
  for (const m of dests) {
    const airport = m.preferredAirport || m.market;
    const scheduled = evidence.scheduled ? evidence.scheduled.has(airport) || (m.airports || []).some(a => evidence.scheduled.has(a)) : null;
    const pr = marketPriority(m, { neighbours: (neigh.get(m.market) || []).length, scheduled });
    const outMonths = evidence.tpOut?.get(m.market) || new Set();
    const retMonths = evidence.tpRet ? (evidence.tpRet.get(m.market) || new Set()) : null;
    const retCount = evidence.tpRetCount?.get(m.market) || 0;
    const anyOut = evidence.tpOutCount ? (evidence.tpOutCount.get(m.market) || 0) > 0 : outMonths.size > 0, anyRet = retMonths ? retMonths.size > 0 : retCount > 0;
    const status = anyOut && anyRet ? 'two-way' : anyOut ? 'outbound-only' : anyRet ? 'return-only' : 'no-evidence';
    const row = { market: m.market, cityId: m.cityId || null, airport, multiAirport: (m.airports || []).length > 1, status, priority: pr.score, parts: pr.parts, requests: 0, tpOnly: 0, unknownReturn: 0 };
    for (const month of months) {
      for (const direction of ['outbound', 'return']) {
        const from = direction === 'outbound' ? originAirport : airport, to = direction === 'outbound' ? airport : originAirport;
        if (fresh(evidence.calendar, from, to, month)) continue;
        let evidenceState;
        if (direction === 'outbound') evidenceState = outMonths.has(month) ? 'tp-only' : 'none';
        else if (retMonths) evidenceState = retMonths.has(month) ? 'tp-only' : 'none';
        else evidenceState = retCount > 0 ? 'unknown' : 'none';
        // Completing a market's missing direction makes it usable at all, so it outranks extra months of a usable one.
        const completes = (direction === 'return' && !anyRet) || (direction === 'outbound' && !anyOut);
        const job = { from, to, month, direction, market: m.market, evidence: evidenceState, priority: round(pr.score * (completes ? 1.2 : 1)) };
        if (evidenceState === 'none') { jobs.push({ ...job, tier: 'gap' }); row.requests++; }
        else if (evidenceState === 'unknown') { unknown.push({ ...job, tier: 'check-store' }); row.unknownReturn++; }
        else { jobs.push({ ...job, tier: 'tp-upgrade' }); row.tpOnly++; }
      }
    }
    perMarket.push(row);
  }
  const order = (a, b) => b.priority - a.priority || a.market.localeCompare(b.market) || a.month.localeCompare(b.month) || a.direction.localeCompare(b.direction);
  const gaps = jobs.filter(j => j.tier === 'gap').sort(order);
  const upgrades = jobs.filter(j => j.tier === 'tp-upgrade').sort(order);
  unknown.sort(order);

  // Strategic intercity proposal (separate): pairs of high-priority eligible markets that a multi-city trip could
  // join, both directions, minus pairs already fresh in the calendar. Never mirrored: each direction is its own job.
  const minPriority = intercity.minPriority ?? 0.6, maxPairs = intercity.maxPairs ?? 40;
  const ranked = perMarket.filter(r => r.priority >= minPriority).sort((a, b) => b.priority - a.priority);
  // Below about 300 km rail or road usually serves the hop, so calendar requests are not spent on it.
  const icNeigh = neighbourMap(dests, { minKm: intercity.minKm ?? 300, maxKm: intercity.maxKm ?? 1500 });
  const byMarket = new Map(dests.map(m => [m.market, m]));
  const pairs = [], seen = new Set();
  for (const r of ranked) {
    for (const n of icNeigh.get(r.market) || []) {
      const other = perMarket.find(x => x.market === n.market);
      if (!other || other.priority < minPriority) continue;
      const key = [r.market, n.market].sort().join('+');
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ a: r.market, b: n.market, km: n.km, score: round((r.priority + other.priority) / 2 - n.km / 15000) });
    }
  }
  pairs.sort((x, y) => y.score - x.score || x.a.localeCompare(y.a));
  const intercityJobs = [];
  for (const p of pairs.slice(0, maxPairs)) {
    const A = byMarket.get(p.a), B = byMarket.get(p.b);
    for (const [x, y] of [[A, B], [B, A]]) for (const month of months) {
      const from = x.preferredAirport || x.market, to = y.preferredAirport || y.market;
      if (fresh(evidence.calendar, from, to, month)) continue;
      intercityJobs.push({ from, to, month, direction: 'intercity', pair: p.a + '+' + p.b, km: p.km, priority: p.score, tier: 'intercity' });
    }
  }

  const usd = n => round(n * costPerRequestUsd, 2);
  const byStatus = perMarket.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
  const count = (list, f) => list.reduce((acc, j) => { const k = f(j); acc[k] = (acc[k] || 0) + 1; return acc; }, {});
  return {
    origin, originAirport, months, costPerRequestUsd,
    markets: { total: dests.length, byStatus, multiAirport: perMarket.filter(r => r.multiAirport).length },
    gaps: { requests: gaps.length, usd: usd(gaps.length), byDirection: count(gaps, j => j.direction), byMonth: count(gaps, j => j.month), byStatus: count(gaps, j => perMarket.find(r => r.market === j.market).status) },
    checkStore: { requests: unknown.length, usd: usd(unknown.length), note: 'return months known only as a count; check the store when the run is built (upper bound)' },
    tpUpgrades: { requests: upgrades.length, usd: usd(upgrades.length) },
    intercity: { pairs: Math.min(maxPairs, pairs.length), requests: intercityJobs.length, usd: usd(intercityJobs.length) },
    perMarket: perMarket.sort((a, b) => b.priority - a.priority || a.market.localeCompare(b.market)),
    jobs: { gaps, checkStore: unknown, tpUpgrades: upgrades, intercity: intercityJobs }
  };
}

// Collection time and refresh load for a selection, from the measured pilot rate and the freshness policy.
function schedule({ requests, perRequestMs = 700, concurrency = 4, invocationMs = 600000, batch = 300 }) {
  const runs = Math.ceil(requests / batch);
  const minutes = round(requests * perRequestMs / 60000, 1);
  return { requests, invocations: runs, batch, estimatedMinutes: minutes, fitsOneInvocation: requests * perRequestMs <= invocationMs, concurrency };
}
function refreshLoad({ pairMonthsByMonthsAhead }) {
  // Calendar policy (calendar-matrix.js): months 0-2 weekly, months 3-6 every two weeks.
  let perMonth = 0;
  for (const [ahead, n] of Object.entries(pairMonthsByMonthsAhead)) perMonth += n * (Number(ahead) < 3 ? 30.4 / 7 : 30.4 / 14);
  return round(perMonth, 0);
}

module.exports = { buildPlan, schedule, refreshLoad, marketPriority, neighbourMap, km, DEFAULT_COST_USD };
