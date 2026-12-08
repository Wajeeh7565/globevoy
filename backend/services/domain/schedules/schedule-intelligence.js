'use strict';
// GV-V54 task C: schedule intelligence derived from collected airport schedules (schedule-collector + schedule-normalize).
//
// What it is for: deciding, before paid live verification, whether a planned leg is likely to be practical: a direct
// service exists at all in the covered week, how often, how long it takes, and when it departs and arrives locally.
// What it is not: published schedules are not tickets, seats, prices or protected connections. Absence of a direct
// flight in the covered windows never means a route cannot be flown (a connection may exist); it is reported as such.
//
// Frequency is classified only from a fully covered run of 7 consecutive local days at the departure airport; one day
// of observations is never turned into a weekly or seasonal frequency. With more than a week covered, the run is cut
// into whole 7-day weeks counted back from its latest day; the headline frequency is the LATEST week (closest to the
// current schedule season, e.g. after the late-March / late-October IATA season change), every week is listed, and a
// change between weeks is flagged. Months are assigned by the local departure date at the departure airport (never
// UTC); a week that spans two months is split between them, and each month reports only its own covered days.
// Clock-change days (23 h / 25 h) count as covered only when the collector saw the whole local day.
//
// The output is derived data (counts, times of day, durations) computed by our own rules from many retrievals. Raw
// provider rows are not kept here: they stay under the collector's retention (7 days on standard caching plans).
//
// Flag: SCHEDULE_PRESCREEN = off (default) | shadow | on. Off: nothing reads this module. Shadow: callers may compute
// and log screens but must not change any candidate. On (owner approval only): callers may demote, never drop,
// candidates with an 'impractical' screen before live verification. Every live check is unchanged.

const DAY_MS = 86400000;
const COVERED = new Set(['ok', 'empty']);
const DEFAULT_EXPIRY_DAYS = 90;
const MODES = new Set(['shadow', 'on']);

function prescreenMode(env = process.env) {
  const m = String(env.SCHEDULE_PRESCREEN || '').trim().toLowerCase();
  return MODES.has(m) ? m : 'off';
}

const minutesOf = hhmm => { const m = /T?(\d{2}):(\d{2})/.exec(String(hhmm || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const localDateOf = local => String(local || '').slice(0, 10) || null;
const median = xs => { const a = xs.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? a[(a.length - 1) >> 1] : null; };
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);

// Fully covered local dates per airport: every planned window for that airport-day ended 'ok' or 'empty'.
function coveredDays(windows) {
  const byDay = new Map();
  for (const w of windows || []) {
    const k = w.airport + '|' + w.localDate;
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(w);
  }
  const out = new Map();
  for (const [k, list] of byDay) {
    if (!list.every(w => COVERED.has(w.status))) continue;
    const [airport, date] = k.split('|');
    if (!out.has(airport)) out.set(airport, new Set());
    out.get(airport).add(date);
  }
  return out;
}

// Runs of consecutive covered dates, in date order.
function runs(dates) {
  const out = [];
  for (const d of [...new Set(dates)].sort()) {
    const cur = out[out.length - 1];
    if (cur && addDays(cur[cur.length - 1], 1) === d) cur.push(d); else out.push([d]);
  }
  return out;
}
// The longest run of consecutive covered dates for an airport (the earliest one on a tie).
function longestRun(dates) {
  return runs(dates).reduce((best, r) => r.length > best.length ? r : best, []);
}
// The run used for weekly frequency: the latest run of at least 7 days, else none.
function frequencyRun(dates) {
  return runs(dates).filter(r => r.length >= 7).pop() || null;
}
// Whole 7-day weeks of a run, counted back from its latest day; returned oldest first.
function weeksOf(run) {
  const weeks = [];
  for (let end = run.length; end - 7 >= 0; end -= 7) weeks.unshift(run.slice(end - 7, end));
  return weeks;
}
const daysInMonth = month => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

function frequencyClass(daysWithService, fullWeek) {
  if (!fullWeek) return 'insufficient-coverage';
  if (daysWithService >= 7) return 'daily';
  if (daysWithService >= 4) return 'frequent';
  if (daysWithService >= 1) return 'infrequent';
  return 'no-direct-observed';
}

// operations: buildDataset(...).operations; windows: collector windows with a status.
// provenance: { provider, collectedFrom, collectedTo, observedAt } (observedAt = when the captures were fetched).
function deriveRouteStats({ operations, windows, provenance = {}, derivedAt = new Date().toISOString(), expiryDays = DEFAULT_EXPIRY_DAYS }) {
  const covered = coveredDays(windows);
  const routes = new Map();
  for (const o of operations || []) {
    const depDate = localDateOf(o.departureLocal);
    if (!depDate || !covered.get(o.from)?.has(depDate)) continue; // only from fully covered departure days
    const k = o.from + '>' + o.to;
    if (!routes.has(k)) routes.set(k, { from: o.from, to: o.to, ops: [] });
    routes.get(k).ops.push(o);
  }
  const expiresAt = new Date(Date.parse(derivedAt) + Math.max(1, expiryDays) * DAY_MS).toISOString();
  const out = [];
  for (const { from, to, ops } of routes.values()) {
    const coveredFrom = covered.get(from) || new Set();
    const run = frequencyRun(coveredFrom);
    const weekList = run ? weeksOf(run) : [];
    const week = weekList.length ? new Set(weekList[weekList.length - 1]) : null;
    const opsByDay = new Map();
    for (const o of ops) { const d = localDateOf(o.departureLocal); opsByDay.set(d, (opsByDay.get(d) || 0) + 1); }
    const daysWithService = week ? [...week].filter(d => opsByDay.has(d)).length : null;
    const weeks = weekList.map(w => { const n = w.filter(d => opsByDay.has(d)).length; return { from: w[0], to: w[w.length - 1], daysWithService: n, frequency: frequencyClass(n, true) }; });
    const monthMap = new Map();
    const opsByMonth = new Map();
    for (const o of ops) {
      const m = localDateOf(o.departureLocal).slice(0, 7);
      if (!opsByMonth.has(m)) opsByMonth.set(m, []);
      opsByMonth.get(m).push(o);
    }
    for (const d of [...coveredFrom].sort()) {
      const m = d.slice(0, 7);
      const row = monthMap.get(m) || { month: m, coveredDays: 0, daysWithService: 0, operations: 0, fullMonthCovered: false, _days: [] };
      row.coveredDays++;
      row._days.push(d);
      if (opsByDay.has(d)) { row.daysWithService++; row.operations += opsByDay.get(d); }
      monthMap.set(m, row);
    }
    const monthStats = {};
    const months = [...monthMap.values()].map(r => {
      const mRun = frequencyRun(r._days);
      const mWeeks = mRun ? weeksOf(mRun) : [];
      const mWeek = mWeeks.length ? mWeeks[mWeeks.length - 1] : null;
      const mWeekDays = mWeek ? mWeek.filter(d => opsByDay.has(d)).length : null;
      const mOps = opsByMonth.get(r.month) || [];
      const mDurations = mOps.map(o => o.durationMin).filter(Number.isFinite);
      const mArrOffsets = mOps.map(o => localDateOf(o.arrivalLocal) && localDateOf(o.departureLocal)
        ? Math.round((Date.parse(localDateOf(o.arrivalLocal)) - Date.parse(localDateOf(o.departureLocal))) / DAY_MS) : null).filter(Number.isFinite);
      const { _days, ...base } = r;
      monthStats[r.month] = {
        fullWeekCovered: Boolean(mWeek),
        frequency: mWeek ? frequencyClass(mWeekDays, true)
          : (r.coveredDays >= 7 ? frequencyClass(Math.round((r.daysWithService / r.coveredDays) * 7), true) : 'insufficient-coverage'),
        departuresLocal: [...new Set(mOps.map(o => String(o.departureLocal).slice(11, 16)))].sort(),
        arrivalsLocal: [...new Set(mOps.map(o => String(o.arrivalLocal || '').slice(11, 16)).filter(Boolean))].sort(),
        minDurationMin: mDurations.length ? Math.min(...mDurations) : null,
        minArrivalDayOffset: mArrOffsets.length ? Math.min(...mArrOffsets) : null,
        maxArrivalDayOffset: mArrOffsets.length ? Math.max(...mArrOffsets) : null,
        operatorsCount: new Set(mOps.filter(o => o.operatorResolved).map(o => o.operator)).size
      };
      return { ...base, fullMonthCovered: r.coveredDays === daysInMonth(r.month) };
    });
    const weekdays = [...new Set(ops.map(o => new Date(localDateOf(o.departureLocal) + 'T00:00:00Z').getUTCDay()))].sort();
    const dep = ops.map(o => minutesOf(o.departureLocal)).filter(Number.isFinite);
    const arrDayOffsets = ops.map(o => localDateOf(o.arrivalLocal) && localDateOf(o.departureLocal)
      ? Math.round((Date.parse(localDateOf(o.arrivalLocal)) - Date.parse(localDateOf(o.departureLocal))) / DAY_MS) : null).filter(Number.isFinite);
    out.push({
      from, to,
      coveredDays: coveredFrom.size, fullWeekCovered: Boolean(week),
      daysWithService, operationsInCoveredDays: ops.length,
      frequency: frequencyClass(daysWithService ?? 0, Boolean(week)),
      weeks, frequencyChangedAcrossWeeks: new Set(weeks.map(w => w.frequency)).size > 1, months, monthStats,
      weekdaysObserved: weekdays,
      departuresLocal: [...new Set(ops.map(o => String(o.departureLocal).slice(11, 16)))].sort(),
      arrivalsLocal: [...new Set(ops.map(o => String(o.arrivalLocal || '').slice(11, 16)).filter(Boolean))].sort(),
      earliestDepartureMin: dep.length ? Math.min(...dep) : null, latestDepartureMin: dep.length ? Math.max(...dep) : null,
      minDurationMin: Math.min(...ops.map(o => o.durationMin).filter(Number.isFinite)),
      medianDurationMin: median(ops.map(o => o.durationMin)),
      minArrivalDayOffset: arrDayOffsets.length ? Math.min(...arrDayOffsets) : null,
      maxArrivalDayOffset: arrDayOffsets.length ? Math.max(...arrDayOffsets) : null,
      operatorsResolved: [...new Set(ops.filter(o => o.operatorResolved).map(o => o.operator))].sort(),
      evidence: 'published-schedule', isTicketOrSeat: false,
      provenance: { provider: provenance.provider || null, collectedFrom: provenance.collectedFrom || null,
        collectedTo: provenance.collectedTo || null, observedAt: provenance.observedAt || null, derivedAt },
      expiresAt
    });
  }
  // Departure airports with a full covered week but no service to a destination are knowable only for pairs we ask
  // about; screenLeg reports them from the coverage index.
  return { schema: 'gv-schedule-route-stats-v1', derivedAt, expiresAt, coverage: [...covered].map(([airport, days]) => ({ airport, days: [...days].sort(), fullWeek: longestRun(days).length >= 7 })), routes: out };
}

function validExpiryMs(expiresAt, now) {
  if (typeof expiresAt !== 'string' && typeof expiresAt !== 'number') return null;
  const ms = typeof expiresAt === 'number' ? expiresAt : Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return null;
  return ms > now ? ms : null;
}

const RAW_FORBIDDEN_FIELDS = new Set(['number', 'flightNumber', 'callSign', 'raw', 'response', 'departures', 'arrivals', 'movements']);
function hasForbiddenRawFields(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return false;
  if (Array.isArray(obj)) return obj.some(x => hasForbiddenRawFields(x, depth + 1));
  for (const [k, v] of Object.entries(obj)) {
    if (RAW_FORBIDDEN_FIELDS.has(k)) return true;
    if (v && typeof v === 'object' && hasForbiddenRawFields(v, depth + 1)) return true;
  }
  return false;
}

function isValidMonthStatsEntry(ms) {
  if (!ms || typeof ms !== 'object') return false;
  if (ms.departuresLocal != null && (!Array.isArray(ms.departuresLocal) || !ms.departuresLocal.every(x => typeof x === 'string'))) return false;
  if (ms.arrivalsLocal != null && (!Array.isArray(ms.arrivalsLocal) || !ms.arrivalsLocal.every(x => typeof x === 'string'))) return false;
  if (ms.minDurationMin != null && !Number.isFinite(ms.minDurationMin)) return false;
  if (ms.operatorsCount != null && !Number.isFinite(ms.operatorsCount)) return false;
  return true;
}

function isValidRouteRow(r) {
  if (!r || typeof r !== 'object') return false;
  if (typeof r.from !== 'string' || !/^[A-Z]{3}$/.test(r.from)) return false;
  if (typeof r.to !== 'string' || !/^[A-Z]{3}$/.test(r.to)) return false;
  if (typeof r.fullWeekCovered !== 'boolean') return false;
  if (!Array.isArray(r.departuresLocal) || !r.departuresLocal.every(x => typeof x === 'string')) return false;
  if (!Array.isArray(r.arrivalsLocal) || !r.arrivalsLocal.every(x => typeof x === 'string')) return false;
  if (r.minDurationMin != null && !Number.isFinite(r.minDurationMin)) return false;
  if (r.months != null && (!Array.isArray(r.months) || !r.months.every(m => m && typeof m.month === 'string' && Number.isFinite(m.coveredDays) && Number.isFinite(m.daysWithService)))) return false;
  if (r.monthStats != null && (typeof r.monthStats !== 'object' || Array.isArray(r.monthStats) || !Object.values(r.monthStats).every(isValidMonthStatsEntry))) return false;
  if (hasForbiddenRawFields(r)) return false;
  return true;
}

// Validate a derived schedule artifact before activation (schema, expiry, no raw flight rows, valid routes/coverage).
function validateDerivedDataset(dataset, { now = Date.now(), requirePeriodStats = false, allowMalformedRows = false } = {}) {
  const errors = [];
  if (!dataset || typeof dataset !== 'object') return { ok: false, errors: ['dataset-not-an-object'] };
  if (dataset.schema !== 'gv-schedule-route-stats-v1') errors.push('invalid-schema');
  if (!validExpiryMs(dataset.expiresAt, now)) errors.push('expired-or-invalid-expiresAt');
  if (!Array.isArray(dataset.routes)) errors.push('missing-routes-array');
  if (!Array.isArray(dataset.coverage)) errors.push('missing-coverage-array');
  if (hasForbiddenRawFields(dataset)) errors.push('contains-raw-provider-fields');
  if (Array.isArray(dataset.routes)) {
    for (let i = 0; i < dataset.routes.length; i++) {
      const r = dataset.routes[i];
      if (!isValidRouteRow(r)) {
        if (!allowMalformedRows) errors.push(`invalid-route-row:${i}`);
        continue;
      }
      if (requirePeriodStats && Array.isArray(r.months)) {
        for (const m of r.months) {
          if (m.coveredDays >= 7 && m.daysWithService > 0 && !r.monthStats?.[m.month]) {
            errors.push(`missing-month-stats:${r.from}>${r.to}|${m.month}`);
          }
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function indexStats(dataset) {
  if (!dataset || typeof dataset !== 'object' || dataset.schema !== 'gv-schedule-route-stats-v1') {
    return { valid: false, routes: new Map(), coverage: new Map(), expiresAt: null };
  }
  const expMs = typeof dataset.expiresAt === 'number' ? dataset.expiresAt : Date.parse(dataset.expiresAt);
  if (!Number.isFinite(expMs) || !Array.isArray(dataset.routes) || !Array.isArray(dataset.coverage)) {
    return { valid: false, routes: new Map(), coverage: new Map(), expiresAt: null };
  }
  const routes = new Map();
  for (const r of dataset.routes) {
    if (isValidRouteRow(r)) routes.set(r.from + '>' + r.to, r);
  }
  const coverage = new Map();
  for (const c of dataset.coverage) {
    if (c && typeof c.airport === 'string' && /^[A-Z]{3}$/.test(c.airport) && Array.isArray(c.days)) {
      coverage.set(c.airport, c);
    }
  }
  return { valid: true, routes, coverage, expiresAt: dataset.expiresAt };
}

const DEFAULT_RULES = { lateArrivalMin: 23 * 60, earlyDepartureMin: 6 * 60, maxDirectBlockMin: 16 * 60 };

// Screen one planned leg. Returns { status: 'practical' | 'caution' | 'impractical' | 'unknown', reasons[], evidence }.
// 'impractical' is reserved for a short trip with evidence from a fully covered week: the direct service is infrequent
// (1-3 days a week) and every observed time is late-night arrival or pre-6am departure, or the shortest direct block
// time exceeds 16 h. No direct service observed or out-of-period travel month is 'unknown', never 'impractical'.
function screenLeg({ from, to, date = null, shortTrip = false }, index, { now = Date.now(), rules = DEFAULT_RULES } = {}) {
  if (!index || index.valid === false || !validExpiryMs(index.expiresAt, now)) return { status: 'unknown', reasons: ['no-current-schedule-evidence'] };
  const r = index.routes.get(from + '>' + to);
  const cov = index.coverage.get(from);
  if (!r) {
    if (cov?.fullWeek) return { status: 'unknown', reasons: ['no-direct-service-observed-in-covered-week'] };
    return { status: 'unknown', reasons: ['departure-airport-not-covered'] };
  }
  if (!r.fullWeekCovered) return { status: 'unknown', reasons: ['insufficient-coverage-for-frequency'], evidence: r };
  // GV-V55 date-matched seasonality guard: when a travel date is provided, require a covered month entry (>= 7 days)
  // for that exact travel month and evaluate frequency/timing strictly from that month's evidence (never from an
  // empty/missing months array or another month's headline).
  const targetMonth = typeof date === 'string' && /^\d{4}-\d{2}/.test(date) ? date.slice(0, 7) : null;
  let matchedMonth = null;
  if (targetMonth) {
    if (!Array.isArray(r.months) || !r.months.length) {
      return { status: 'unknown', reasons: ['no-schedule-evidence-for-travel-month'] };
    }
    matchedMonth = r.months.find(x => x.month === targetMonth) || null;
    if (!matchedMonth || matchedMonth.coveredDays < 7) {
      return { status: 'unknown', reasons: ['no-schedule-evidence-for-travel-month'] };
    }
    if (matchedMonth.daysWithService <= 0) {
      return { status: 'unknown', reasons: ['no-direct-service-observed-in-travel-month'] };
    }
  }
  // GV-QUALITY-V55-R2: when a travel date is provided, require period-specific monthStats[targetMonth]
  // (never fall back to route-level pooled departuresLocal/arrivalsLocal/minDurationMin/minArrivalDayOffset
  // from a legacy row, and leave missing individual metrics unknown rather than cross-month contaminated).
  let mStats = null;
  if (targetMonth) {
    mStats = r.monthStats?.[targetMonth] || null;
    if (!mStats || typeof mStats !== 'object') {
      return { status: 'unknown', reasons: ['missing-period-specific-schedule-stats'] };
    }
    if (typeof mStats.frequency !== 'string' || mStats.frequency === 'insufficient-coverage' || mStats.frequency === 'no-direct-observed') {
      return { status: 'unknown', reasons: ['insufficient-period-frequency-evidence'] };
    }
  }
  const activeFrequency = matchedMonth ? mStats.frequency : r.frequency;
  const activeDepartures = matchedMonth ? (Array.isArray(mStats.departuresLocal) ? mStats.departuresLocal : []) : r.departuresLocal;
  const activeArrivals = matchedMonth ? (Array.isArray(mStats.arrivalsLocal) ? mStats.arrivalsLocal : []) : r.arrivalsLocal;
  const activeMinDuration = matchedMonth ? (Number.isFinite(mStats.minDurationMin) ? mStats.minDurationMin : null) : r.minDurationMin;
  const activeMinArrOffset = matchedMonth ? (Number.isInteger(mStats.minArrivalDayOffset) ? mStats.minArrivalDayOffset : null) : (r.minArrivalDayOffset ?? null);
  const activeMaxArrOffset = matchedMonth ? (Number.isInteger(mStats.maxArrivalDayOffset) ? mStats.maxArrivalDayOffset : null) : (r.maxArrivalDayOffset ?? null);
  const activeOperatorsCount = matchedMonth
    ? (Number.isFinite(mStats.operatorsCount) ? mStats.operatorsCount : null)
    : (Array.isArray(r.operatorsResolved) ? r.operatorsResolved.length : 0);
  const activeDaysWithService = matchedMonth ? matchedMonth.daysWithService : r.daysWithService;
  const reasons = [];
  const deps = activeDepartures.map(minutesOf).filter(Number.isFinite);
  const arrs = activeArrivals.map(minutesOf).filter(Number.isFinite);
  const allLate = arrs.length && arrs.every(m => m >= rules.lateArrivalMin || m < 4 * 60);
  const allEarly = deps.length && deps.every(m => m < rules.earlyDepartureMin);
  if (allLate) reasons.push('every-observed-arrival-is-late-night');
  if (allEarly) reasons.push('every-observed-departure-is-before-6am');
  if (Number.isFinite(activeMinDuration) && activeMinDuration > rules.maxDirectBlockMin) reasons.push('direct-block-time-over-16h');
  if (activeFrequency === 'infrequent') reasons.push('infrequent-direct-service');
  const impractical = shortTrip && ((activeFrequency === 'infrequent' && (allLate || allEarly)) || (Number.isFinite(activeMinDuration) && activeMinDuration > rules.maxDirectBlockMin));
  return { status: impractical ? 'impractical' : reasons.length ? 'caution' : 'practical', reasons, evidence: { frequency: activeFrequency, daysWithService: activeDaysWithService, departuresLocal: activeDepartures, arrivalsLocal: activeArrivals, minDurationMin: activeMinDuration, minArrivalDayOffset: activeMinArrOffset, maxArrivalDayOffset: activeMaxArrOffset, operatorsCount: activeOperatorsCount, months: Array.isArray(r.months) ? r.months : [], matchedMonth: matchedMonth ? matchedMonth.month : null, expiresAt: r.expiresAt } };
}

// Advisory connectivity & practicality score for one planned leg.
// Rules:
//   - Missing/unobserved/expired/out-of-period evidence ('unknown') scores 0 (neutral: never penalized, never treated as unavailable).
//   - Frequent service is NEVER treated as cheap (this scores schedule practicality/reliability, never price).
//   - Rewards high-frequency, multi-carrier competition, daytime timing, and confirmed seasonal month coverage;
//     penalizes 'caution' and 'impractical' legs modestly so verification order favors practical routes first.
function scoreLeg(leg, index, options = {}) {
  const screened = screenLeg(leg, index, options);
  if (screened.status === 'unknown') {
    return { ...screened, score: 0, multiCarrier: false, overnightOffset: null, seasonalMatch: null };
  }
  const ev = screened.evidence || {};
  const freqScore = ev.frequency === 'daily' ? 0.04 : ev.frequency === 'frequent' ? 0.02 : -0.03;
  const multiCarrier = (ev.operatorsCount || 0) >= 2;
  const competitionBonus = multiCarrier ? 0.02 : 0;
  let timingPenalty = 0;
  if (screened.reasons.includes('every-observed-arrival-is-late-night')) timingPenalty -= 0.03;
  if (screened.reasons.includes('every-observed-departure-is-before-6am')) timingPenalty -= 0.02;
  if (screened.reasons.includes('direct-block-time-over-16h')) timingPenalty -= 0.04;
  let seasonalMatch = null, seasonalAdj = 0;
  const targetMonth = typeof leg.date === 'string' && /^\d{4}-\d{2}/.test(leg.date) ? leg.date.slice(0, 7) : null;
  if (targetMonth && Array.isArray(ev.months) && ev.months.length) {
    const m = ev.months.find(x => x.month === targetMonth);
    if (m && m.coveredDays >= 7) {
      seasonalMatch = m.daysWithService > 0;
      seasonalAdj = seasonalMatch ? 0.015 : -0.025;
    }
  }
  const base = screened.status === 'impractical' ? -0.10 : freqScore + competitionBonus + timingPenalty + seasonalAdj;
  const score = Math.max(-0.12, Math.min(0.08, Number(base.toFixed(4))));
  const overnightOffset = Number.isInteger(ev.minArrivalDayOffset) && ev.minArrivalDayOffset > 0 ? ev.minArrivalDayOffset : null;
  return { ...screened, score, multiCarrier, overnightOffset, seasonalMatch };
}

// Screen and score an itinerary's legs. Strictly advisory; only the live check and final guard decide.
function screenItinerary(legs, index, options = {}) {
  const screens = (legs || []).map(l => ({ from: l.from, to: l.to, ...scoreLeg(l, index, options) }));
  const status = screens.some(s => s.status === 'impractical') ? 'impractical' : screens.some(s => s.status === 'caution') ? 'caution'
    : screens.length && screens.every(s => s.status === 'practical') ? 'practical' : 'unknown';
  const known = screens.filter(s => s.status !== 'unknown');
  const score = known.length ? Number((known.reduce((sum, s) => sum + s.score, 0) / screens.length).toFixed(4)) : 0;
  const multiCarrierLegs = screens.filter(s => s.multiCarrier).length;
  const overnightLegs = screens.filter(s => s.overnightOffset && s.overnightOffset > 0).length;
  return { status, score, knownLegs: known.length, multiCarrierLegs, overnightLegs, legs: screens };
}

// Minimum observed arrival-day offset from covered direct schedule stats (null if unknown/expired/out-of-period/0).
// Advisory inspection helper only; never used to shrink allocatable stays without exact itinerary timing.
function scheduleArrivalOffset(from, to, index, { now = Date.now(), date = null } = {}) {
  if (!index || index.valid === false || !validExpiryMs(index.expiresAt, now)) return null;
  const r = index.routes.get(from + '>' + to);
  if (!r || !r.fullWeekCovered) return null;
  const targetMonth = typeof date === 'string' && /^\d{4}-\d{2}/.test(date) ? date.slice(0, 7) : null;
  if (targetMonth) {
    if (!Array.isArray(r.months) || !r.months.length) return null;
    const m = r.months.find(x => x.month === targetMonth);
    if (!m || m.coveredDays < 7 || m.daysWithService <= 0) return null;
    const mStats = r.monthStats?.[targetMonth];
    if (!mStats || !Number.isInteger(mStats.minArrivalDayOffset)) return null;
    return mStats.minArrivalDayOffset > 0 ? mStats.minArrivalDayOffset : null;
  }
  return Number.isInteger(r.minArrivalDayOffset) && r.minArrivalDayOffset > 0 ? r.minArrivalDayOffset : null;
}

// Safe runtime loader for permitted derived schedule stats (gv-schedule-route-stats-v1 only; never raw captures).
const loadedStatsCache = new Map();
function loadScheduleIndex(env = process.env, { dataset = null, now = Date.now(), fsModule = null } = {}) {
  if (dataset) {
    if (!validateDerivedDataset(dataset, { now, allowMalformedRows: true }).ok) return null;
    const idx = indexStats(dataset);
    return idx.valid ? idx : null;
  }
  const filePath = String(env.SCHEDULE_STATS_PATH || '').trim();
  if (!filePath) return null;
  const cached = loadedStatsCache.get(filePath);
  if (cached && cached.until > now) return cached.index && validExpiryMs(cached.index.expiresAt, now) ? cached.index : null;
  try {
    const fs = fsModule || require('node:fs');
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!validateDerivedDataset(parsed, { now, allowMalformedRows: true }).ok) return null;
    const idx = indexStats(parsed);
    if (!idx.valid) return null;
    loadedStatsCache.set(filePath, { index: idx, until: now + 300_000 });
    return idx;
  } catch (_) {
    return null;
  }
}

module.exports = { prescreenMode, coveredDays, longestRun, frequencyRun, weeksOf, frequencyClass, deriveRouteStats, validateDerivedDataset, indexStats, screenLeg, scoreLeg, screenItinerary, scheduleArrivalOffset, loadScheduleIndex, DEFAULT_RULES };
