'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { catalogue, wantedThemes } = require('../../backend/services/domain/planner-v2/city-catalogue');
const { createFareBook } = require('../../backend/services/domain/planner-v2/fare-book');
const { buildInstance } = require('../../backend/services/domain/planner-v2/planner-instance');
const { plannerQuery } = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { search } = require('../../backend/services/domain/planner-v2/planner-search');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
const { plan, sendsOf } = require('../../backend/services/domain/planner-v2/verification-planner');
const { select, selectHubBalanced } = require('../../backend/services/domain/planner-v2/diverse-verification');
const { citySet, identity } = require('../../backend/services/domain/planner-v2/candidate-archive');
const { createFeasibility } = require('../../backend/services/domain/planner-v2/feasibility');
const { evaluateTour, diagnose } = require('../../backend/services/domain/routing/route-feasibility');
const { createHotelPrior } = require('../../backend/services/domain/pricing/hotel-prior');
const { fromSetting } = require('../../backend/services/domain/planner-v2/flight-calibration');
const { _internal: graph } = require('../../backend/services/domain/routing/global-route-graph');
const { _internal: v1 } = require('../../backend/services/domain/fare-map/fare-map-optimizer');

const HOME = 'YTO', DAY = 86400000, SLOTS = 24;
const caps = { maxChecks: 8, maxSends: 20, hotelPrefetch: true };
const round = n => Math.round(n * 100) / 100;
const ordered = t => t.cities.join('>');
const citiesOf = ts => [...new Set(ts.flatMap(t => t.cities))].sort();
const floor = ts => ts.reduce((a, b) => !a || b.planningUsd < a.planningUsd ? b : a, null);
const mean = xs => xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
const fareKey = r => [r.origin, r.destination].join('>');

function open(bytes) {
  const raw = JSON.parse(bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes);
  const cohort = Array.isArray(raw) ? raw[0] : raw;
  const clock = cohort.now ?? Date.parse(cohort.takenAt);
  assert.ok(Number.isFinite(clock));
  const today = new Date(clock).toISOString().slice(0, 10);
  const home = c => c === 'YYZ' || c === 'YTZ' ? HOME : c;
  const compatible = r => {
    const t = Date.parse(r.observedAt);
    return Number.isFinite(t) && t <= clock && t >= clock - 3 * DAY && r.priceUsd > 0 &&
      v1.date(r.departureDate) === r.departureDate && r.departureDate >= today &&
      r.month === r.departureDate.slice(0, 7) && !r.stale && r.freshness !== 'stale' &&
      !r.dateEstimated && !r.mirrored && r.observedAtKnown !== false &&
      /^[A-Z]{3}$/.test(r.origin) && /^[A-Z]{3}$/.test(r.destination) && home(r.origin) !== home(r.destination);
  };
  const normalized = r => ({ ...r, origin: home(r.origin), destination: home(r.destination),
    ...(r.source === 'ignav-calendar' ? { stops: null } : {}) });
  const base = Array.isArray(raw) ? [...cohort.root, ...cohort.partitions, ...cohort.calendar] : Object.values(cohort.partitions).flat();
  return { clock, hash: createHash('sha256').update(bytes).digest('hex'),
    base: base.filter(r => ['ignav-calendar', 'travelpayouts-cached'].includes(r.source) && compatible(r)).map(normalized),
    dates: Object.values(cohort.dates || {}).flat().filter(r =>
      ['travelpayouts-month-matrix', 'travelpayouts-date-pass'].includes(r.source) && compatible(r)).map(normalized) };
}

function intake(data, pq, wanted, admission) {
  const first = pq.dates[0], last = new Date(Date.parse(pq.dates.at(-1)) + pq.opts.maxDays * DAY).toISOString().slice(0, 10);
  const months = Array.from(new Set(Array.from({ length: (Date.parse(last) - Date.parse(first)) / DAY + 1 }, (_, i) =>
    new Date(Date.parse(first) + i * DAY).toISOString().slice(0, 7))));
  const base = data.base.filter(r => months.includes(r.month));
  const book = rows => createFareBook({ nowMs: data.clock, home: HOME }).addRows(rows);
  const root = book(base.filter(r => r.origin === HOME)).coverage(HOME).map(x => x.to);
  const incumbents = root.slice(0, SLOTS);
  assert.equal(incumbents.length, SLOTS, 'Comparison needs all 24 affordability slots');
  const incumbentReads = new Set([HOME, ...incumbents]);
  const priceBase = base.filter(r => incumbentReads.has(r.origin) || r.source === 'ignav-calendar');
  const catalogueRows = catalogue({ exclude: [HOME], wanted });
  const returns = new Set(base.filter(r => r.destination === HOME).map(r => r.origin));
  const europe = new Set(catalogueRows.filter(c => c.family === 'europe').map(c => c.code));
  const dateRowOrigins = new Set(data.dates.filter(r => months.includes(r.month)).map(r => r.origin));
  const priorOrder = [...root.filter(c => europe.has(c) && returns.has(c)), ...root.filter(c => europe.has(c)), HOME, ...incumbents];
  const dateSlots = [...new Set(priorOrder)].slice(0, Math.floor(SLOTS / months.length));
  const datePass = data.dates.filter(r => months.includes(r.month) && dateSlots.includes(r.origin));
  const dynamicResult = admission?.(base, data.clock, pq.dates, pq.opts.maxDays, wanted) ?? null;
  const dynamic = dynamicResult?.dynamic ?? [];
  const dynamicCodes = new Set(dynamic.map(c => c.code));
  const dynamicRows = base.filter(r => dynamicCodes.has(r.origin));
  const directions = new Set([...priceBase, ...datePass, ...dynamicRows].map(fareKey));
  return { catalogueRows, dynamicResult, dynamic, dynamicCodes, incumbents, dateSlots, datePass,
    populatedDatePartitions: dateSlots.filter(c => dateRowOrigins.has(c)).length,
    priceBase, dynamicRows, directions, makeBook: book };
}

function interest(t, cities, wanted) {
  const samples = t.cities.flatMap(c => wanted.map(theme => cities.get(c)?.themes?.[theme]));
  const scores = samples.filter(Number.isFinite);
  return { known: scores.length, possible: samples.length, score: mean(scores) };
}

function run(data, input, pq, query, wanted, options) {
  const start = performance.now(), pickedCities = [...input.catalogueRows, ...(options.dynamic ? input.dynamic : [])];
  const cities = new Map(pickedCities.map(c => [c.code, c]));
  const home = catalogue({ codes: [HOME] })[0];
  const feasible = createFeasibility({ originCode: HOME, originRow: home.row, cities });
  const raw = [...input.priceBase, ...(options.date ? input.datePass : []), ...(options.dynamic ? input.dynamicRows : [])];
  const original = input.makeBook(raw);
  const d = options.dynamic ? input.dynamicCodes : new Set();
  const book = { ...original, lookup(from, to, date) {
    const f = original.lookup(from, to, date);
    return f?.mirrored && (d.has(from) || d.has(to)) ? null : f;
  } };
  const rejection = {};
  const check = t => {
    if (t.cities.filter(c => d.has(c)).length > 1) {
      rejection['multiple-collector-stops'] = 1 + (rejection['multiple-collector-stops'] || 0); return false;
    }
    const verdict = feasible.check(t);
    for (const rule of verdict.reasons) {
      const key = rule.split(':')[0];
      rejection[key] = 1 + (rejection[key] || 0);
    }
    return verdict.ok;
  };
  const hotelPrior = createHotelPrior({ baseNightly: c => graph.nightlyUsd(c.row) * (d.has(c.code) ? 1.15 : 1) });
  const inst = buildInstance({ origin: HOME, dates: pq.dates, fareBook: book, catalogue: pickedCities, hotelPrior,
    calibration: fromSetting('travelpayouts-cached:1.89:0.35'), minTier: 'standard', query, nowMs: data.clock, stayRule: feasible.stayRule });
  const result = search(inst, { budgetUsd: pq.budgetUsd }, { ...pq.opts, datesPerMonth: 4, keepTop: 400, deadlineMs: 2500,
    maxLabels: 400000, archivePolicy: options.archive, archiveThemes: wanted, archiveAccept: check });
  const fits = result.all.filter(t => t.planningUsd <= result.limitUsd && (options.archive || check(t)));
  const direction = new Set(raw.map(fareKey));
  const ranker = createRanker();
  const ctx = { limitUsd: result.limitUsd, cities, party: inst.party, originPos: home, originCountry: home.countryCode };
  return { fits, ctx, scope: result.scope, feasible, rejection, ranker, wanted,
    directions: pickedCities.filter(c => direction.has(HOME + '>' + c.code) && direction.has(c.code + '>' + HOME)).length,
    searchMs: round(performance.now() - start) };
}

function evaluate(run, improve) {
  const time = performance.now(), { fits, ranker, ctx } = run;
  const seen = new Set();
  const ranked = ranker.rank(fits, ctx, { topN: 12 }).filter(t => {
    const key = citySet(t.cities);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  const similarity = (a, b) => ranker.similarity(a, b, ctx);
  const selector = improve === 'hub' ? selectHubBalanced : select;
  const planned = improve ? selector(fits.map(t => ({ ...t, ranking: ranker.score(t, ctx), interestCoverage: interest(t, ctx.cities, run.wanted) })),
    { ...caps, limitUsd: ctx.limitUsd, similarities: similarity }) : plan(ranked, { ...caps, ctx, similarity });
  assert.ok(planned.order.length <= 8 && planned.sends <= 20);
  const useful = [];
  const measures = planned.order.map(t => {
    const shape = diagnose(evaluateTour(run.feasible.liveShape(t)));
    useful.push(...shape.stops.map(s => s.usableHours));
    return { route: ordered(t), start: t.start, end: t.end, usd: t.planningUsd, chance: t.pWithinLimit,
      modeledUsableHours: shape.stops.map(s => s.usableHours), requestedInterest: interest(t, ctx.cities, run.wanted),
      documentedDurationLegs: t.legs.filter(l => l.durationMinutes > 0).length,
      observedStops: t.legs.map(l => l.stops), inferredArrivalOffsets: run.feasible.liveShape(t).assumed.map(l => l.offset) };
  });
  const frequency = {};
  for (const t of planned.order) for (const c of t.cities) frequency[c] = (frequency[c] || 0) + 1;
  const counts = Object.values(frequency), stops = counts.reduce((a, b) => a + b, 0);
  const priceFloor = floor(fits)?.planningUsd ?? null;
  const tripShapes = Object.fromEntries([1, 2, 3].map(n => {
    const ts = fits.filter(t => t.cities.length === n);
    const best = ts.map(t => ({ t, score: ranker.score(t, ctx).score })).sort((a, b) => b.score - a.score)[0];
    const choice = best ? { route: ordered(best.t), start: best.t.start, end: best.t.end, score: best.score, usd: best.t.planningUsd,
      chance: best.t.pWithinLimit, standaloneSends: new Set(sendsOf(best.t)).size,
      shortlisted: improve ? planned.consideredIdentities.has(identity(best.t)) : ranked.some(t => identity(t) === identity(best.t)),
      encounteredTradeoffLimit: improve ? planned.tradeoffs.has(identity(best.t)) : null } : null;
    return [n, { candidates: ts.length, routes: new Set(ts.map(ordered)).size, destinations: citiesOf(ts).length,
      selections: planned.order.filter(t => t.cities.length === n).length, cheapestUsd: floor(ts)?.planningUsd ?? null, best: choice }];
  }));
  return { eligible: ctx.cities.size, bidirectionalPriceMarkets: run.directions, feasibleDestinations: citiesOf(fits).length,
    feasible: fits.length, ordered: new Set(fits.map(ordered)).size, unordered: new Set(fits.map(t => citySet(t.cities))).size,
    tripShapes, priceFloor, priceFloorSelected: priceFloor == null ? null : planned.order.some(t => t.planningUsd === priceFloor),
    verificationDestinations: counts.length, topShare: stops ? round(Math.max(...counts) / stops) : null,
    hhi: stops ? round(counts.reduce((n, c) => n + (c / stops) ** 2, 0)) : null,
    meanBudgetConfidence: mean(planned.order.map(t => t.pWithinLimit)), meanKnownInterest: mean(measures.flatMap(m =>
      Array(m.requestedInterest.known).fill(m.requestedInterest.score))), modeledUsableHoursPerStay: mean(useful),
    checks: planned.order.length, sends: planned.sends, planned: measures, exchanges: planned.exchanges ?? null, rejectedByGuard: run.rejection,
    rejectedBySelector: planned.rejected ?? null, scope: run.scope, searchMs: run.searchMs, selectionMs: round(performance.now() - time) };
}

function preserveFloor(run, control) {
  const incumbent = floor(control.fits), found = floor(run.fits);
  if (!incumbent || found && found.planningUsd <= incumbent.planningUsd) return;
  const remainder = run.fits.filter(t => identity(t) !== identity(incumbent));
  const similar = remainder.filter(t => t.cities.length === incumbent.cities.length);
  const discard = (similar.length ? similar : remainder).sort((a, b) => a.utility - b.utility)[0];
  run.fits = [incumbent, ...remainder.filter(t => t !== discard)].slice(0, 400);
}

function scenario(data, query, admission) {
  const pq = plannerQuery(query, { nowMs: data.clock, env: {} });
  const wanted = wantedThemes(query);
  const input = intake(data, pq, wanted, admission);
  const variants = {
    A: {}, B: { date: true }, cappedUtility: { date: true, archive: 'utility' }, shapeReserve: { date: true, archive: 'shapes' },
    archiveOnly: { date: true, archive: 'balanced' }, archiveOffDate: { archive: 'balanced' },
    D: { date: true, dynamic: true }, F: { date: true, dynamic: true, archive: 'balanced' },
  };
  const searches = Object.fromEntries(Object.entries(variants).map(([k, o]) => [k, run(data, input, pq, query, wanted, o)]));
  for (const k of ['cappedUtility', 'shapeReserve', 'archiveOnly', 'F']) preserveFloor(searches[k], searches.B);
  preserveFloor(searches.archiveOffDate, searches.A);
  const arms = Object.fromEntries(Object.entries(searches).map(([name, result]) => [name, evaluate(result, name === 'F')]));
  arms.C = evaluate(searches.archiveOnly, true);
  arms.C_hub = evaluate(searches.archiveOnly, 'hub');
  arms.F_hub = evaluate(searches.F, 'hub');
  arms.selectorOnly = evaluate(searches.B, true);
  arms.C_dateOff = evaluate(searches.archiveOffDate, true);
  arms.E = { status: 'blocked-on-expanded-authorized-matched-schedule-evidence' };
  assert.ok(!searches.B.fits.length || arms.C.priceFloor <= arms.B.priceFloor);
  return { query, data: { dateRows: input.datePass.length, dateSlots: input.dateSlots.length,
    populatedDateOrigins: input.populatedDatePartitions, incumbents: input.incumbents, admittedCollector: input.dynamic.map(c => c.code),
    accommodationGaps: [...(input.dynamicResult?.decisions.values() ?? [])].filter(r => /^lodging/.test(r)).length },
    arms };
}

if (require.main === module) {
  const [, , file, coverage] = process.argv;
  if (!file || !coverage) throw new Error('Usage: v49-replay.cjs <authorized snapshot> <path to PR264 destination-coverage directory>');
  globalThis.fetch = () => { throw new Error('Offline replay'); };
  const admission = require(resolve(coverage, 'replay.cjs')).intake;
  const data = open(readFileSync(file));
  const budgets = [700, 1000, 1500, 2000, 2500, 3000, 4000];
  const scenarios = ['2027-01', '2027-02'].flatMap((month, i) => budgets.map(budget =>
    scenario(data, { origin: HOME, month, budget, currency: 'CAD', adults: 1,
      themes: i ? 'nature,food' : 'culture,history' }, admission)));
  console.log(JSON.stringify({ cutoff: new Date(data.clock).toISOString(), sha256: data.hash,
    baseRows: data.base.length, datePassRows: data.dates.length, scenarios }, null, 2));
}

module.exports = { open, intake, scenario };
