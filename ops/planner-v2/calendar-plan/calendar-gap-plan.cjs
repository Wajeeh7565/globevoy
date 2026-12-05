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
  // One request per market and per request airport: cities that share a market code (Durham and Raleigh on RDU) or an
  // airport are requested once, and an airport without airline service is never requested.
  const dests = [], skipped = [], seenMarket = new Set(), seenAirport = new Map();
  for (const m of markets) {
    if (m.market === origin) continue;
    const airport = requestAirport(m).airport;
    if (seenMarket.has(m.market)) { skipped.push({ market: m.market, cityId: m.cityId || null, reason: 'duplicate-market-code' }); continue; }
    if (seenAirport.has(airport)) { skipped.push({ market: m.market, cityId: m.cityId || null, reason: 'shares-request-airport', with: seenAirport.get(airport) }); continue; }
    if (NO_AIRLINE_SERVICE.has(airport)) { skipped.push({ market: m.market, cityId: m.cityId || null, reason: 'no-airline-service', airport }); continue; }
    seenMarket.add(m.market); seenAirport.set(airport, m.market); dests.push(m);
  }
  const neigh = neighbourMap(dests);
  const jobs = [], unknown = [], perMarket = [];
  for (const m of dests) {
    const req = requestAirport(m), airport = req.airport;
    const scheduled = evidence.scheduled ? evidence.scheduled.has(airport) || (m.airports || []).some(a => evidence.scheduled.has(a)) : null;
    const pr = marketPriority(m, { neighbours: (neigh.get(m.market) || []).length, scheduled });
    const outMonths = evidence.tpOut?.get(m.market) || new Set();
    const retMonths = evidence.tpRet ? (evidence.tpRet.get(m.market) || new Set()) : null;
    const retCount = evidence.tpRetCount?.get(m.market) || 0;
    const anyOut = evidence.tpOutCount ? (evidence.tpOutCount.get(m.market) || 0) > 0 : outMonths.size > 0, anyRet = retMonths ? retMonths.size > 0 : retCount > 0;
    const status = anyOut && anyRet ? 'two-way' : anyOut ? 'outbound-only' : anyRet ? 'return-only' : 'no-evidence';
    const row = { market: m.market, cityId: m.cityId || null, airport, ...(req.overridden ? { registryPreferredAirport: m.preferredAirport, airportOverride: req.reason } : {}), multiAirport: (m.airports || []).length > 1, status, priority: pr.score, parts: pr.parts, requests: 0, tpOnly: 0, unknownReturn: 0 };
    for (const month of months) {
      for (const direction of ['outbound', 'return']) {
        const from = direction === 'outbound' ? originAirport : airport, to = direction === 'outbound' ? airport : originAirport;
        if (fresh(evidence.calendar, from, to, month)) continue;
        let evidenceState;
        if (direction === 'outbound') evidenceState = outMonths.has(month) ? 'tp-only' : 'none';
        else if (retMonths) evidenceState = retMonths.has(month) ? 'tp-only' : 'none';
        else if (retCount > 0 && evidence.storeReturns) {
          // Read from the store (read-only): a fresh return row for this exact month is Travelpayouts evidence; a stale
          // or missing one still needs a request (set C, now exact rather than an upper bound).
          const st = evidence.storeReturns.get(m.market + '|' + month);
          evidenceState = st === 'fresh' ? 'tp-only' : st === 'stale' ? 'store-stale' : 'store-missing';
        }
        else evidenceState = retCount > 0 ? 'unknown' : 'none';
        // Completing a market's missing direction makes it usable at all, so it outranks extra months of a usable one.
        const completes = (direction === 'return' && !anyRet) || (direction === 'outbound' && !anyOut);
        const job = { from, to, month, direction, market: m.market, evidence: evidenceState, priority: round(pr.score * (completes ? 1.2 : 1)) };
        if (evidenceState === 'none') { jobs.push({ ...job, tier: 'gap' }); row.requests++; }
        else if (evidenceState === 'unknown' || evidenceState === 'store-stale' || evidenceState === 'store-missing') { unknown.push({ ...job, tier: 'check-store' }); row.unknownReturn++; }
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
      const from = requestAirport(x).airport, to = requestAirport(y).airport;
      if (from === to || NO_AIRLINE_SERVICE.has(from) || NO_AIRLINE_SERVICE.has(to)) continue;
      if (fresh(evidence.calendar, from, to, month)) continue;
      intercityJobs.push({ from, to, month, direction: 'intercity', pair: p.a + '+' + p.b, km: p.km, priority: p.score, tier: 'intercity' });
    }
  }

  const usd = n => round(n * costPerRequestUsd, 2);
  const byStatus = perMarket.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
  const count = (list, f) => list.reduce((acc, j) => { const k = f(j); acc[k] = (acc[k] || 0) + 1; return acc; }, {});
  return {
    origin, originAirport, months, costPerRequestUsd,
    markets: { total: dests.length, byStatus, multiAirport: perMarket.filter(r => r.multiAirport).length, skipped },
    gaps: { requests: gaps.length, usd: usd(gaps.length), byDirection: count(gaps, j => j.direction), byMonth: count(gaps, j => j.month), byStatus: count(gaps, j => perMarket.find(r => r.market === j.market).status) },
    checkStore: { requests: unknown.length, usd: usd(unknown.length), byEvidence: count(unknown, j => j.evidence), note: evidence.storeReturns ? 'return months read from the store: stale or missing rows only' : 'return months known only as a count; check the store when the run is built (upper bound)' },
    airportOverrides: perMarket.filter(r => r.airportOverride).map(r => ({ market: r.market, airport: r.airport, registryPreferredAirport: r.registryPreferredAirport, reason: r.airportOverride })),
    tpUpgrades: { requests: upgrades.length, usd: usd(upgrades.length) },
    intercity: { pairs: Math.min(maxPairs, pairs.length), requests: intercityJobs.length, usd: usd(intercityJobs.length) },
    perMarket: perMarket.sort((a, b) => b.priority - a.priority || a.market.localeCompare(b.market)),
    jobs: { gaps, checkStore: unknown, tpUpgrades: upgrades, intercity: intercityJobs }
  };
}

// Execution under the limits that actually apply (V49 correction):
// - the calendar job runs inside the recommendations Lambda, whose timeout is 90 s;
// - Ignav's local guard allows 60 requests a minute and 1,000 an hour per Lambda instance. A refusal is reported as
//   'ignav-local-quota-exhausted', which the job treats as a stop (nothing is sent or counted past it);
// - IGNAV_QUOTA_DAILY (670) is account-wide and shared with live searches, so a collection day keeps a live reserve.
// Each invocation therefore sends at most `perInvocation` (default 50, leaving 10 of the minute for a live search that
// lands on the same warm instance) and invocations are spaced `spacingSec` apart (default 70 s).
const LIMITS = Object.freeze({ lambdaTimeoutMs: 90000, guardPerMinute: 60, guardPerHour: 1000, dailyCap: 670 });
function schedule({ requests, perInvocation = 50, spacingSec = 70, perRequestMs = 700, concurrency = 4, dailyLiveReserve = 270, limits = LIMITS }) {
  if (!(perInvocation > 0 && perInvocation <= limits.guardPerMinute)) throw Error(`perInvocation must be 1..${limits.guardPerMinute} (Ignav per-instance guard)`);
  if (!(spacingSec >= 60)) throw Error('invocations must be at least 60 s apart (the guard counts a rolling minute)');
  const invocationSec = Math.ceil(perInvocation / concurrency) * perRequestMs / 1000;
  if (invocationSec * 1000 > limits.lambdaTimeoutMs / 2) throw Error('an invocation must finish well inside the 90 s Lambda timeout');
  const perHour = Math.min(Math.floor(3600 / spacingSec), Math.floor(limits.guardPerHour / perInvocation)) * perInvocation;
  const perDay = Math.floor((limits.dailyCap - dailyLiveReserve) / perInvocation) * perInvocation;
  if (perDay <= 0) throw Error('the daily live reserve leaves no room for collection');
  const days = [];
  for (let left = requests; left > 0; left -= perDay) {
    const n = Math.min(perDay, left), inv = Math.ceil(n / perInvocation);
    days.push({ requests: n, invocations: inv, minutes: round((inv - 1) * spacingSec / 60 + invocationSec / 60, 1) });
  }
  return { requests, perInvocation, invocations: Math.ceil(requests / perInvocation), spacingSec, invocationSeconds: round(invocationSec, 1),
    maxPerHour: perHour, maxPerDay: perDay, dailyLiveReserve, days, limits: { ...limits } };
}

// Monthly calendar budget under the purpose cap: what is left for refresh after the new collection, per week.
function monthlyBudget({ purposeCap = 1500, collect = 0, weeks = 4.35 }) {
  const refresh = Math.max(0, purposeCap - collect);
  return { purposeCap, collect, refresh, refreshPerWeek: Math.floor(refresh / weeks), fits: collect <= purposeCap };
}

// Request airport for a market. The registry's preferred airport is wrong for some markets (closed, without airline
// service, or without the long-haul service a YYZ calendar needs). The corrections are shared with the route graph
// (backend/services/domain/routing/airport-corrections.js, keyed by stable cityId), so live checks and the calendar
// ask for the same airport. A correction is used only if it is one of the market's own airports.
const { AIRPORT_CORRECTIONS } = require('../../../backend/services/domain/routing/airport-corrections');
// Airports that must never be requested: closed or without scheduled airline service.
const NO_AIRLINE_SERVICE = Object.freeze(new Set(['NAY', 'DKR', 'DET', 'ORL', 'BBU', 'YIP']));
let correctionsByMarket = null;
function marketCorrections() {
  if (correctionsByMarket) return correctionsByMarket;
  const I = require('../../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
  correctionsByMarket = {};
  for (const r of I.rows()) { const c = AIRPORT_CORRECTIONS[r.unifiedRegistry?.cityId]; if (c) correctionsByMarket[I.code(r)] = c; }
  return correctionsByMarket;
}
function requestAirport(m) {
  const o = (m.cityId && AIRPORT_CORRECTIONS[m.cityId]) || marketCorrections()[m.market];
  const own = new Set([...(m.airports || []), m.market]);
  if (o && own.has(o.airport)) return { airport: o.airport, overridden: (m.preferredAirport || m.market) !== o.airport, reason: o.reason };
  return { airport: m.preferredAirport || m.market, overridden: false, reason: null };
}

// Operator invocation events for a job list: exact pair-months, perInvocation per event (see schedule()).
function invocationEvents(jobs, { origin = 'YYZ', storeOrigin = 'YTO', perInvocation = 50 } = {}) {
  const out = [];
  for (let i = 0; i < jobs.length; i += perInvocation) {
    const part = jobs.slice(i, i + perInvocation).map(j => ({ from: j.from, to: j.to, month: j.month, kind: j.direction === 'intercity' ? 'intercity' : j.direction }));
    out.push({ globevoyJob: 'ignav-calendar', origin, storeOrigin, jobs: part, maxRequests: part.length });
  }
  return out;
}

function refreshLoad({ pairMonthsByMonthsAhead }) {
  // Calendar policy (calendar-matrix.js): months 0-2 weekly, months 3-6 every two weeks.
  let perMonth = 0;
  for (const [ahead, n] of Object.entries(pairMonthsByMonthsAhead)) perMonth += n * (Number(ahead) < 3 ? 30.4 / 7 : 30.4 / 14);
  return round(perMonth, 0);
}

module.exports = { buildPlan, schedule, monthlyBudget, invocationEvents, requestAirport, refreshLoad, marketPriority, neighbourMap, km, DEFAULT_COST_USD, LIMITS, NO_AIRLINE_SERVICE };
