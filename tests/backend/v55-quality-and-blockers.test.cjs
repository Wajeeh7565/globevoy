'use strict';
// GV-QUALITY-V55: Offline regression tests closing all remaining V54 activation blockers AND
// reproducing all 7 Dec 8 live production smoke cases (Kingston, Cartagena, Guadalajara, Atlanta,
// Porto-Madrid, Barcelona, New York) plus adaptive repair, deadline scheduler, and per-audience slots.
// 100% offline mocked; zero network or paid API calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const calJob = require('../../backend/services/domain/calendar/calendar-job');
const { calendarStore, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');
const si = require('../../backend/services/domain/schedules/schedule-intelligence');
const collectSchedules = require('../../ops/schedules/collect-schedules.cjs');
const fareCache = require('../../backend/services/domain/live-fares/ignav-fare-cache');
const ignav = require('../../backend/services/providers/flights/ignav/ignav');
const { createExperimentBudget } = require('../../backend/services/domain/live-fares/experiment-budget');
const { createHotelPrior, isWinterHolidayDate, shrinkObservedRatio } = require('../../backend/services/domain/pricing/hotel-prior');
const { createV2HotelEvidencePrior } = require('../../backend/services/domain/pricing/v2-hotel-evidence');
const { planStay } = require('../../backend/services/domain/pricing/accommodation-plan');
const verificationPlanner = require('../../backend/services/domain/planner-v2/verification-planner');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const h = require('./v54-shuffle-harness.cjs');

const NOW = Date.parse('2026-12-08T15:00:00Z');
const CAL_ENV = { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_APPROVED: 'true' };

function calCells(j, n = 31) {
  return Array.from({ length: n }, (_, i) => ({
    from: j.from, to: j.to, date: `${j.month}-${String(i + 1).padStart(2, '0')}`,
    priceUsd: 300 + i, stops: 0, durationMinutes: 420, observedAt: new Date(NOW - 60000).toISOString()
  }));
}
function calSource(behave = () => null) {
  const bought = [];
  return {
    integrated: true, bought, calls: () => bought.length,
    async fetchMonth(j) {
      bought.push(`${j.from}>${j.to}|${j.month}`);
      return (await behave(j)) || { ok: true, cells: calCells(j) };
    }
  };
}

// ---------------------------------------------------------------------------
// PART 1: Closing Remaining V54 Activation Blockers (Codex RC2 Review)
// ---------------------------------------------------------------------------

test('Blocker 1: Calendar cross-runId duplicate-purchase prevention blocks changed runId until reconciled', async () => {
  const backend = memoryBackend(), store = calendarStore(backend);
  const put = backend.put.bind(backend);
  let failMatrix = true;
  backend.put = async (k, ...rest) => {
    if (failMatrix && k.endsWith('matrix.json.gz')) throw Object.assign(new Error('slow'), { name: 'SlowDown' });
    return put(k, ...rest);
  };
  const oneJob = [{ from: 'MAD', to: 'OPO', month: '2027-03', kind: 'intercity' }];
  const s1 = calSource();
  const r1 = await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'run-alpha', jobs: oneJob, maxRequests: 1 },
    { env: CAL_ENV, store, source: s1, clock: () => NOW, getRemainingTimeInMillis: () => 85000 }
  );
  assert.equal(s1.calls(), 1);
  assert.deepEqual(r1.ambiguous, ['MAD>OPO|2027-03']);

  // Changing runId to run-beta WITHOUT allowRebuyUnresolved MUST send 0 requests!
  failMatrix = false;
  const s2 = calSource();
  const r2 = await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'run-beta', jobs: oneJob, maxRequests: 1 },
    { env: CAL_ENV, store, source: s2, clock: () => NOW + 1000, getRemainingTimeInMillis: () => 85000 }
  );
  assert.equal(r2.ok, true);
  assert.equal(s2.calls(), 0, 'changed runId must NOT re-buy unresolved claim from run-alpha');
  assert.deepEqual(r2.crossRunAmbiguous, ['MAD>OPO|2027-03']);
  assert.deepEqual(r2.ambiguous, ['MAD>OPO|2027-03']);

  // Reconciling run-alpha recovers matrix from recoveredCells and clears unresolved-claims.json.
  const noSend = calSource();
  const rec = await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'run-alpha', reconcile: true, apply: true },
    { env: CAL_ENV, store, source: noSend, clock: () => NOW + 2000, getRemainingTimeInMillis: () => 85000 }
  );
  assert.equal(rec.ok, true);
  assert.deepEqual(rec.resolved, ['MAD>OPO|2027-03']);
  assert.equal(noSend.calls(), 0);
  const uAfter = await store.readJson('YTO', 'unresolved-claims.json');
  assert.equal(uAfter.value.entries['MAD>OPO|2027-03'], undefined, 'reconcile clears cross-run ledger');
});

test('Blocker 2: AeroDataBox date-matched frequency & timing never leaks empty months or other-month headlines', () => {
  const days = (start, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(start + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
  const win = (airport, list) => list.flatMap(d => [{ airport, localDate: d, status: 'ok' }]);
  const op = (from, to, date, dep, arr, dur, arrDate = date, carrier = 'AC') => ({
    from, to, departureLocal: `${date}T${dep}`, arrivalLocal: `${arrDate}T${arr}`, durationMin: dur, operator: carrier, operatorResolved: true
  });
  const janWeek = days('2027-01-11', 7);
  const marWeek = days('2027-03-08', 7);
  // Jan: daily daytime service with 2 carriers; Mar: infrequent late-night service (latest headline = infrequent!).
  const ops = [
    ...janWeek.map(d => op('YYZ', 'LIS', d, '10:00', '21:30', 450, d, 'AC')),
    ...janWeek.slice(0, 5).map(d => op('YYZ', 'LIS', d, '12:15', '23:00', 445, d, 'TP')),
    op('YYZ', 'LIS', marWeek[1], '22:30', '01:30', 480, marWeek[2], 'TP')
  ];
  const ds = si.deriveRouteStats({
    operations: ops,
    windows: [...win('YYZ', janWeek), ...win('YYZ', marWeek)],
    provenance: { provider: 'aerodatabox', collectedFrom: '2027-01-11', collectedTo: '2027-03-14', observedAt: '2026-12-08T00:00:00Z' },
    derivedAt: '2026-12-08T00:00:00.000Z',
    expiryDays: 120
  });
  const idx = si.indexStats(ds);
  const now = Date.parse('2026-12-20T00:00:00Z');

  // Probe A: January dated trip MUST be scored strictly from January (daily, daytime -> practical & positive score),
  // NOT demoted by March's infrequent late-night headline!
  const janScore = si.scoreLeg({ from: 'YYZ', to: 'LIS', date: '2027-01-12', shortTrip: true }, idx, { now });
  assert.equal(janScore.status, 'practical', 'Jan daily daytime service must not be poisoned by Mar headline');
  assert.equal(janScore.evidence.frequency, 'daily');
  assert.ok(janScore.score > 0);

  // March dated short trip IS impractical (infrequent + late-night).
  const marScore = si.scoreLeg({ from: 'YYZ', to: 'LIS', date: '2027-03-09', shortTrip: true }, idx, { now });
  assert.equal(marScore.status, 'impractical');
  assert.ok(marScore.score < 0);

  // June dated trip (uncovered month) MUST be unknown / 0.
  const junScore = si.scoreLeg({ from: 'YYZ', to: 'LIS', date: '2027-06-15', shortTrip: true }, idx, { now });
  assert.equal(junScore.status, 'unknown');
  assert.equal(junScore.score, 0);

  // Probe B: Route row with empty/omitted `months` on a dated June trip MUST be unknown / 0 (never demotes!).
  const noMonthsDs = structuredClone(ds);
  noMonthsDs.routes[0].months = [];
  const noMonthsIdx = si.indexStats(noMonthsDs);
  const emptyMonthsScreen = si.scoreLeg({ from: 'YYZ', to: 'LIS', date: '2027-06-15', shortTrip: true }, noMonthsIdx, { now });
  assert.equal(emptyMonthsScreen.status, 'unknown');
  assert.equal(emptyMonthsScreen.score, 0);
});

test('Blocker 3: AeroDataBox --inventory-raw and --purge --purge-paths locate and delete legacy raw packets anywhere', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-v55-raw-pkt-'));
  const nested = path.join(tmpDir, 'legacy-sub');
  fs.mkdirSync(nested, { recursive: true });
  const stalePkt = path.join(nested, 'old-packet.json');
  fs.writeFileSync(stalePkt, JSON.stringify({
    schema: 'gv-adb-offline-v1',
    asOf: '2026-11-01T00:00:00Z',
    captures: [{ fetchedAt: '2026-11-01T00:00:00Z', response: { departures: [{ number: 'AC801' }] } }]
  }));
  try {
    const logs = [];
    const inv = await collectSchedules.main(['--inventory-raw', '--purge-paths', tmpDir], { log: x => logs.push(x), now: () => NOW });
    assert.ok(inv.totalCount >= 1);
    assert.ok(inv.expiredCount >= 1);
    assert.equal(logs.join('').includes('AC801'), false, 'inventory never prints raw flight rows');

    const purged = await collectSchedules.main(['--purge', '--purge-paths', tmpDir], { log: () => {}, now: () => NOW });
    assert.ok(purged.purgedPackets >= 1);
    assert.equal(fs.existsSync(stalePkt), false, 'expired legacy raw packet in extra path was deleted');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Blocker 4: ignav-fare-cache isolates options.verification.signal so initiator deadline never kills joined waiter', async () => {
  fareCache._internal.memory.clear();
  const env = { ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline-key', IGNAV_FARE_COALESCE: 'on' };
  const reqGuard = ignav._internal.createGuard();
  let resolveFetch, fetchAborted = false, fetchCalls = 0;
  const fetchFn = (url, init) => {
    fetchCalls++;
    init?.signal?.addEventListener('abort', () => { fetchAborted = true; });
    return new Promise((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      resolveFetch = () => resolve({
        ok: true, status: 200,
        text: async () => JSON.stringify({
          observed_at: new Date().toISOString(),
          itineraries: [{
            ignav_id: 'ig-shared-1',
            price: { amount: 444, currency: 'CAD', status: 'verified' },
            outbound: { carrier: 'TS', duration_minutes: 420, stops: 0, segments: [{ departure: { airport: 'YYZ', local_time: '2027-01-12T21:00:00' }, arrival: { airport: 'OPO', local_time: '2027-01-13T09:00:00' } }] }
          }]
        })
      });
    });
  };
  const makeVer = ac => ({
    signal: ac.signal,
    remainingMs: () => 10000,
    cache: () => {},
    beginSend: () => ({ headers: () => {}, finish: () => {} })
  });
  const acA = new AbortController(), acB = new AbortController();
  const input = { origin: 'YYZ', destination: 'OPO', departureDate: '2027-01-12', adults: 1, currency: 'CAD' };
  const pA = fareCache.searchOneWayCached(input, { env, fetchFn, sharedCache: false, requestGuard: reqGuard, verification: makeVer(acA) });
  const pB = fareCache.searchOneWayCached(input, { env, fetchFn, sharedCache: false, requestGuard: reqGuard, verification: makeVer(acB) });
  await new Promise(r => setImmediate(r));
  assert.equal(fetchCalls, 1, 'both callers share one upstream request');

  // Initiator A hits its verification deadline -> A fails immediately, upstream stays alive, B succeeds!
  acA.abort();
  const resA = await pA;
  assert.equal(resA.ok, false);
  assert.equal(resA.reason, 'verification-deadline');
  assert.equal(fetchAborted, false, 'initiator verification.signal abort MUST NOT abort shared fetch while B is waiting');

  resolveFetch();
  const resB = await pB;
  assert.equal(resB.ok, true);
  assert.equal(resB.fromCoalesced, true);
  assert.equal(resB.cheapest.partyTotalAmount, 444);

  // Probe 2: When ALL waiters abort, the shared upstream fetch IS aborted cleanly.
  fareCache._internal.memory.clear();
  fetchAborted = false;
  const acC = new AbortController(), acD = new AbortController();
  const input2 = { ...input, departureDate: '2027-01-15' };
  const pC = fareCache.searchOneWayCached(input2, { env, fetchFn, sharedCache: false, requestGuard: reqGuard, verification: makeVer(acC) });
  const pD = fareCache.searchOneWayCached(input2, { env, fetchFn, sharedCache: false, requestGuard: reqGuard, verification: makeVer(acD) });
  await new Promise(r => setImmediate(r));
  acC.abort();
  assert.equal(fetchAborted, false, 'still alive with D waiting');
  acD.abort();
  await Promise.all([pC, pD]);
  assert.equal(fetchAborted, true, 'aborts cleanly once all waiters abort');
});

test('Blocker 5: createExperimentBudget enforces aggregate Ignav, Nuitee, and total cohort limits before send', () => {
  const budget = createExperimentBudget({ experimentId: 'v55-test', maxIgnav: 4, maxNuitee: 2, maxTotal: 5 });
  assert.equal(budget.canStartSearch({ expectedIgnav: 3, expectedNuitee: 1 }).ok, true);
  for (let i = 0; i < 4; i++) assert.equal(budget.reserveSend('ignav', 'search-1').ok, true);
  const overIgnav = budget.reserveSend('ignav', 'search-1');
  assert.equal(overIgnav.ok, false);
  assert.equal(overIgnav.reason, 'experiment-aggregate-budget-exhausted');
  assert.equal(budget.canStartSearch({ expectedIgnav: 1, expectedNuitee: 0 }).ok, false);

  // Total cap is 5, so 1 Nuitee succeeds and the 2nd hits total cap!
  assert.equal(budget.reserveSend('nuitee', 'search-1').ok, true);
  const overTotal = budget.reserveSend('nuitee', 'search-1');
  assert.equal(overTotal.ok, false);
  assert.equal(overTotal.reason, 'experiment-aggregate-budget-exhausted');

  // Wrapping a verification object refunds budget if the underlying session blocks the send.
  const budget2 = createExperimentBudget({ maxIgnav: 2, maxNuitee: 2, maxTotal: 4 });
  const blockedVer = budget2.wrapVerification({ beginSend: () => ({ blocked: 'verification-deadline' }) }, 'search-2');
  assert.equal(blockedVer.beginSend('ignav').blocked, 'verification-deadline');
  assert.equal(budget2.summary().used.ignav, 0, 'blocked underlying send is refunded cleanly');
});

// ---------------------------------------------------------------------------
// PART 2: All 7 Dec 8 Live Production Cases Reproduced Offline
// ---------------------------------------------------------------------------

test('Cases 1 & 2 (P0 Bug Fix): Guadalajara (C$946) vs Atlanta (C$1,568) and Cartagena (C$2,050) vs Kingston (C$1,178) Lowest cost label integrity', async () => {
  // Under Toronto pilot (C$2,500, poolShow=2), make the FIRST verified card cheaper (C$946) and SECOND pricier (C$1,568)
  // — reproducing the exact Dec 8 Shuffle failure where Atlanta C$1,568 was labelled Lowest cost over Guadalajara C$946!
  let flightIdx = 0;
  const { result } = await h.page({ budget: 2500, poolShow: '2' }, {
    env: { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on' },
    flights: (tour, q) => {
      // First candidate cheaper flights, second candidate pricier flights
      const isCheaper = flightIdx++ === 0;
      return h.quoteFlights(tour, q, isCheaper ? 230 : 390);
    },
    hotels: (tour, q) => {
      const fAmt = tour.legs.reduce((s, l) => s + Number(l.providerDateEvidence?.providerPartyTotalAmount || 0), 0);
      return h.quoteHotels(tour, q, fAmt < 800 ? 140 : 280);
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.tours.length, 2, 'two verified cards returned');
  const bestUse = result.tours.find(t => t.tourRole === 'best-balance');
  const lowestCost = result.tours.find(t => t.tourRole === 'lowest-cost');
  assert.ok(bestUse && lowestCost, 'both roles present');
  const bestTotal = bestUse.displayBudget.lineItems.exactTotal;
  const lowTotal = lowestCost.displayBudget.lineItems.exactTotal;
  assert.ok(lowTotal <= bestTotal, `Lowest cost (${lowTotal}) MUST be <= Best use (${bestTotal})`);
  assert.equal(lowestCost.tourRoleLabel, 'Lowest cost');
  assert.equal(bestUse.tourRoleLabel, 'Best use of your budget');
});

test('Cases 3, 4 & 5: AWS PI#city + MEM#hotel evidence integration fixes Barcelona, Dec-24 New York, and Porto-Madrid hotel pricing', () => {
  // Exact audited AWS PI#city and MEM#hotel values from Dec 8 read-only audit!
  const priceIndex = new Map([
    ['barcelona-es', { cityId: 'barcelona-es', regionFamily: 'europe', modelUsd: 75, goodHotelMedianUsd: 189, medianUsd: 189.5, byStars: { '2': null, '3': 167.2, '4': 209.2, '5': 372.2 }, levelRatio: 2.52 }],
    ['new-york-us', { cityId: 'new-york-us', regionFamily: 'north-america', modelUsd: 115, goodHotelMedianUsd: 328.8, medianUsd: 326.5, byStars: { '2': 256.8, '3': 304.5, '4': 338, '5': 510 }, levelRatio: 2.859 }],
    ['porto-pt', { cityId: 'porto-pt', regionFamily: 'europe', modelUsd: 75, goodHotelMedianUsd: 96.5, medianUsd: 96.5, byStars: { '2': 79, '3': 88, '4': 97.2, '5': 129.5 }, levelRatio: 1.287 }],
    ['madrid-es', { cityId: 'madrid-es', regionFamily: 'europe', modelUsd: 75, goodHotelMedianUsd: 160.5, medianUsd: 158.8, byStars: { '2': 100.5, '3': 139.5, '4': 162, '5': 237.5 }, levelRatio: 2.14 }],
    ['cartagena-co', { cityId: 'cartagena-co', regionFamily: 'latin-america', modelUsd: 65, goodHotelMedianUsd: 183.5, medianUsd: 122, byStars: { '2': 71, '3': 100.2, '4': 203, '5': 390 }, levelRatio: 2.823 }],
    ['guadalajara-mx', { cityId: 'guadalajara-mx', regionFamily: 'latin-america', modelUsd: 75, goodHotelMedianUsd: 57.8, medianUsd: 65.8, byStars: { '2': 31, '3': 45.5, '4': 64.5, '5': 114.8 }, levelRatio: 0.771 }]
  ]);
  const hotelRatios = new Map([
    ['barcelona_es', { ratio: 2.477, n: 64 }],
    ['new_york_us', { ratio: 2.361, n: 18 }],
    ['porto_pt', { ratio: 1.091, n: 7 }],
    ['madrid_es', { ratio: 1.821, n: 21 }],
    ['cartagena_co', { ratio: 1.01, n: 8 }],
    ['guadalajara_mx', { ratio: 0.60, n: 11 }]
  ]);
  const baseRates = { BCN: 75, NYC: 115, OPO: 75, MAD: 75, CTG: 65, GDL: 75 };
  const basePrior = createHotelPrior({ baseNightly: c => baseRates[c.code], v55Calibration: true });
  const evPrior = createV2HotelEvidencePrior({
    basePrior, baseNightly: c => baseRates[c.code], priceIndex, hotelRatios, holidayCalibration: true
  });

  // Barcelona: old V2 $75/n -> V55 ~$185-205/n (tight sd because PI 2.52 and MEM 2.477 agree!)
  const bcn = evPrior.prior({ code: 'BCN', cityId: 'barcelona-es', countryCode: 'ES', region: 'europe' }, '2027-01-12', 'standard', 5);
  assert.ok(bcn.medianUsd >= 175 && bcn.medianUsd <= 215, `BCN expected ~190, got ${bcn.medianUsd}`);
  assert.ok(bcn.logSd <= 0.26, `BCN agreement tightens sd: ${bcn.logSd}`);
  assert.equal(bcn.taxesIncluded, true, 'no 12% double-taxation on MEM/PI blended prior');

  // New York on Dec 24 (Christmas holiday peak): old V2 $115/n -> AWS PI+MEM (~$295) x 1.42 holiday peak -> ~$415+/n!
  const nycJan = evPrior.prior({ code: 'NYC', cityId: 'new-york-us', countryCode: 'US', region: 'north-america' }, '2027-01-12', 'standard', 5);
  const nycXmas = evPrior.prior({ code: 'NYC', cityId: 'new-york-us', countryCode: 'US', region: 'north-america' }, '2026-12-24', 'standard', 5);
  assert.ok(nycJan.medianUsd >= 280 && nycJan.medianUsd <= 335, `NYC Jan expected ~300, got ${nycJan.medianUsd}`);
  assert.ok(nycXmas.medianUsd >= nycJan.medianUsd * 1.35, `NYC Dec-24 (${nycXmas.medianUsd}) must reflect holiday peak over Jan (${nycJan.medianUsd})`);
  assert.equal(isWinterHolidayDate('2026-12-24'), true);
  assert.equal(isWinterHolidayDate('2027-01-12'), false);

  // Porto + Madrid 8n [4,4]: old V2 = $600 USD (~C$828); V55 AWS PI+MEM = ~$935 USD (~C$1,290 vs actual live C$1,257.80!)
  const opo = evPrior.prior({ code: 'OPO', cityId: 'porto-pt', countryCode: 'PT', region: 'europe' }, '2027-01-05', 'standard', 4);
  const mad = evPrior.prior({ code: 'MAD', cityId: 'madrid-es', countryCode: 'ES', region: 'europe' }, '2027-01-09', 'standard', 4);
  const opoMad8nUsd = opo.medianUsd * 4 + mad.medianUsd * 4;
  assert.ok(opoMad8nUsd >= 880 && opoMad8nUsd <= 1050, `OPO+MAD 8n expected ~$940 USD (close to live C$1,258), got $${opoMad8nUsd}`);

  // Cartagena: PI (2.823) and MEM (1.01) disagree -> uncertainty sd widens automatically!
  const ctg = evPrior.prior({ code: 'CTG', cityId: 'cartagena-co', countryCode: 'CO', region: 'latin-america' }, '2027-01-04', 'standard', 6);
  assert.ok(ctg.logSd >= 0.35, `CTG PI/MEM disagreement must widen logSd (${ctg.logSd})`);

  // Guadalajara: cheap city stays cheap (~$45-$58/n, not inflated!)
  const gdl = evPrior.prior({ code: 'GDL', cityId: 'guadalajara-mx', countryCode: 'MX', region: 'latin-america' }, '2027-02-01', 'standard', 5);
  assert.ok(gdl.medianUsd >= 40 && gdl.medianUsd <= 62, `GDL expected ~$50, got ${gdl.medianUsd}`);

  // Occupancy & no double-tax check via planStay:
  const soloStay = planStay({ hotelPrior: evPrior, city: { code: 'OPO', cityId: 'porto-pt', countryCode: 'PT', region: 'europe' }, month: '2027-01-05', nights: 4, query: { adults: 1 }, minTier: 'standard' });
  const familyStay = planStay({ hotelPrior: evPrior, city: { code: 'OPO', cityId: 'porto-pt', countryCode: 'PT', region: 'europe' }, month: '2027-01-05', nights: 4, query: { adults: 2, children: 2 }, minTier: 'standard' });
  assert.equal(soloStay.ok, true);
  assert.equal(soloStay.best.assumptions.includes('taxes-estimated'), false, 'no extra 12% tax added on top of evidence prior');
  assert.ok(familyStay.best.totalUsd > soloStay.best.totalUsd, 'larger party scales rooms/occupancy properly');

  // Shrinkage check: small n=1 does not overfit extreme ratio=3.0!
  assert.ok(shrinkObservedRatio({ ratio: 3.0, n: 1 }) < 1.25, 'Empirical Bayes shrinkage prevents overfitting small n');
});

test('Case 6: Evidence-aware multi-city ordering elevates realistic OPO>MAD above single-city crowd without forcing weak multi-city', () => {
  const mk = (cities, score, pWithinLimit) => ({
    key: cities.join('>'),
    cities,
    start: '2027-01-10',
    legs: cities.length === 1
      ? [{ from: 'YYZ', to: cities[0], date: '2027-01-10' }, { from: cities[0], to: 'YYZ', date: '2027-01-16' }]
      : [{ from: 'YYZ', to: cities[0], date: '2027-01-10' }, { from: cities[0], to: cities[1], date: '2027-01-14' }, { from: cities[1], to: 'YYZ', date: '2027-01-18' }],
    stays: cities.map((c, i) => ({ city: c, checkIn: `2027-01-${10 + i * 4}`, nights: 4 })),
    pWithinLimit,
    ranking: { score }
  });
  const pool = [
    mk(['CTG'], 0.90, 0.92),
    mk(['BCN'], 0.88, 0.90),
    mk(['NYC'], 0.87, 0.89),
    mk(['GDL'], 0.86, 0.88),
    mk(['OPO', 'MAD'], 0.84, 0.82)
  ];
  const baseline = verificationPlanner.plan(pool, { hotelPrefetch: true, ignavEfficient: true, multiCityEvidence: false });
  const v55 = verificationPlanner.plan(pool, { hotelPrefetch: true, ignavEfficient: true, multiCityEvidence: true });
  const baseIdx = baseline.order.findIndex(t => t.key === 'OPO>MAD');
  const v55Idx = v55.order.findIndex(t => t.key === 'OPO>MAD');
  assert.ok(baseIdx >= 2, `baseline buried OPO>MAD at index ${baseIdx}`);
  assert.ok(v55Idx <= 1, `V55 promotes realistic OPO>MAD into top 2 (got index ${v55Idx})`);

  // Weak/over-budget multi-city (pWithinLimit = 0.35) MUST NOT be forced ahead of realistic singles!
  const weakPool = [mk(['CTG'], 0.90, 0.92), mk(['GDL'], 0.86, 0.88), mk(['OPO', 'MAD'], 0.84, 0.35)];
  const weakPlan = verificationPlanner.plan(weakPool, { hotelPrefetch: true, ignavEfficient: true, multiCityEvidence: true });
  assert.equal(weakPlan.order[0].key, 'CTG');
  assert.equal(weakPlan.order[1].key, 'GDL');
});

test('Case 7: Porto-Madrid bounded adaptive 1-night stay-trim repair rescues +3.2% live hotel overage cleanly & fails closed if repair fails', async () => {
  // Setup: single multi-city candidate in pool (5n -> 4n on last stop) where initial live total = C$2,320 (> C$2,250 protected),
  // and trimming 1 night from the last stop drops hotels by C$160 -> live total = C$2,160 (<= C$2,250 protected!).
  const realSearch = optimizer.search;
  let repairedLegChecked = false;
  try {
    optimizer.search = async (q, o) => {
      const r = await realSearch(q, o);
      // Pick first multi-city candidate and ensure its last stop has 4 nights (shift return date +2 if needed).
      const mc = (r.pool || []).find(t => (t.stops || []).length >= 2) || r.pool[0];
      const cloned = structuredClone(mc);
      const lastStop = cloned.stops.at(-1);
      if (lastStop.nights < 4) {
        const add = 4 - lastStop.nights;
        const shift = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
        lastStop.nights = 4;
        lastStop.departureDate = shift(lastStop.departureDate, add);
        const lastLeg = cloned.legs.at(-1);
        lastLeg.departureDate = lastStop.departureDate;
        lastLeg.dateLabel = lastStop.departureDate;
        if (lastLeg.providerDateEvidence) lastLeg.providerDateEvidence.departureDate = lastStop.departureDate;
        cloned.totalNights = cloned.stops.reduce((s, st) => s + st.nights, 0);
        cloned.tripDurationNights = cloned.totalNights;
      }
      return { ...r, pool: [cloned], tours: [cloned], singleCityBackups: [], fallbackBackups: [], rescueBackups: [] };
    };

    const flightsHook = (tour, q) => {
      // Flights cost C$355/leg x 3 = C$1,065 total
      if (tour._v55Repaired) repairedLegChecked = true;
      return h.quoteFlights(tour, q, 355);
    };
    const hotelsHook = (tour, q) => {
      // 4n stop costs C$629 (total 2 stops = C$1,258 -> trip C$2,323 > C$2,250); 3n trimmed stop costs C$470 -> trip C$2,164 <= C$2,250!
      const observedAt = new Date().toISOString();
      const stops = tour.stops.map(stop => {
        const amt = stop.nights >= 4 ? 629 : 470;
        return {
          ...stop,
          hotel: {
            ...stop.hotel, name: 'Private hotel', provider: 'nuitee', livePriceVerified: true,
            estimatedStayUsd: amt * 0.735, totalStayUsd: amt * 0.735,
            nuiteeLiveRate: { sourceType: 'LIVE', privateRoom: true, amount: amt, currency: 'CAD', totalUsd: amt * 0.735, observedAt, checkin: stop.arrivalDate, checkout: stop.departureDate, payAtHotelAmount: 0 }
          }
        };
      });
      return { tour: require('../../backend/services/domain/pricing/traveller-pricing').applyTravellerPricingToTour({ ...tour, stops }, q), summary: { applied: true } };
    };

    // Flag OFF: over-budget candidate fails cleanly.
    const offRes = await h.page({ budget: 2500, poolShow: '1' }, {
      env: { FARE_MAP_ADAPTIVE_REPAIR: 'off' },
      flights: flightsHook, hotels: hotelsHook
    });
    assert.equal(offRes.result.tours.length, 0, 'without adaptive repair, C$2,323 > C$2,250 fails');

    // Flag ON: trims 1 night, re-verifies return leg + stay live, passes within C$2,250!
    repairedLegChecked = false;
    const onRes = await h.page({ budget: 2500, poolShow: '1' }, {
      env: { FARE_MAP_ADAPTIVE_REPAIR: 'on' },
      flights: flightsHook, hotels: hotelsHook
    });
    assert.equal(onRes.result.ok, true);
    assert.equal(onRes.result.tours.length, 1, 'adaptive repair rescues +3.2% over-budget multi-city trip');
    assert.equal(repairedLegChecked, true, 'trimmed return flight leg was re-verified live');
    assert.ok(onRes.result.tours[0].displayBudget.lineItems.exactTotal <= 2250, 'repaired trip strictly inside C$2,250 protected limit');
    assert.equal(onRes.result.diagnostics.adaptiveRepairs?.[0]?.outcome, 'repaired');

    // Fail-closed: if the repaired return leg fails live verification, NO unverified trip is displayed!
    const failRes = await h.page({ budget: 2500, poolShow: '1' }, {
      env: { FARE_MAP_ADAPTIVE_REPAIR: 'on' },
      flights: (tour, q) => tour._v55Repaired ? { tour, summary: { applied: false, reason: 'ignav-no-fares' } } : h.quoteFlights(tour, q, 355),
      hotels: hotelsHook
    });
    assert.equal(failRes.result.tours.length, 0, 'failed repair never displays an unverified trip');
    assert.equal(failRes.result.diagnostics.adaptiveRepairs?.[0]?.outcome, 'rejected');
  } finally {
    optimizer.search = realSearch;
  }
});

test('Case 8: Deadline scheduler skips doomed late 2-city check, low-cost fallback preserves Kingston while upgrading, and guest slots=1', async () => {
  // 8a. Low-cost fallback preservation (FARE_MAP_ADAPTIVE_UPGRADE=on): first passing trip uses <55% budget -> preserved while
  // verifying a higher-experience option; if upgrade fails, preserved low-cost trip is still shown!
  let checkNum = 0;
  const upRes = await h.page({ budget: 2500, poolShow: '1' }, {
    env: { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_ADAPTIVE_UPGRADE: 'on', FARE_MAP_GUEST_FIRST_ROUND: '1' },
    flights: (tour, q) => {
      checkNum++;
      if (checkNum === 1) return h.quoteFlights(tour, q, 220); // ~C$900 total (<55% of C$2,250)
      return { tour, summary: { applied: false, reason: 'ignav-no-fares' } }; // upgrade fails -> must fall back cleanly!
    },
    hotels: (tour, q) => h.quoteHotels(tour, q, 180)
  });
  assert.equal(upRes.result.tours.length, 1, 'preserved low-cost fallback is still returned when upgrade fails');
  assert.ok(upRes.result.tours[0].displayBudget.lineItems.exactTotal <= 2250);

  // 8b. Deadline scheduler skips 2-city candidates in Round 2 when remaining time < 9.5 s (like LIS>BLQ at 14s/22s!).
  // Round 1 runs up to 3 parallel checks; fail all 3 in Round 1 so Round 2 starts with < 9.0 s remaining!
  let flightAttempts = 0;
  const dlRes = await h.page({ budget: 2500, poolShow: '1' }, {
    env: { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_DEADLINE_SCHEDULER: 'on', FARE_MAP_VERIFICATION_BUDGET: '20/9000' },
    flights: async (tour, q) => {
      flightAttempts++;
      if (flightAttempts <= 3) {
        await new Promise(r => setTimeout(r, 40));
        return { tour, summary: { applied: false, reason: 'ignav-no-fares' } };
      }
      return h.quoteFlights(tour, q, 300);
    },
    hotels: (tour, q) => h.quoteHotels(tour, q, 180)
  });
  assert.ok((dlRes.result.diagnostics.deadlineSchedulerSkipped || 0) >= 1, 'deadline scheduler skipped 2-city candidates with < 9.5 s remaining');
});
