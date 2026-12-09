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

  // Barcelona: old V2 $75/n -> V55 ~$170-195/n (tight sd because PI 3* and MEM 2.477 agree!)
  const bcn = evPrior.prior({ code: 'BCN', cityId: 'barcelona-es', countryCode: 'ES', region: 'europe' }, '2027-01-12', 'standard', 5);
  assert.ok(bcn.medianUsd >= 165 && bcn.medianUsd <= 215, `BCN expected ~179, got ${bcn.medianUsd}`);
  assert.ok(bcn.logSd <= 0.26, `BCN agreement tightens sd: ${bcn.logSd}`);
  assert.equal(bcn.taxesIncluded, true, 'no 12% double-taxation on MEM/PI blended prior');
  assert.equal(bcn.currency, 'USD');
  assert.equal(bcn.occupancyBasis, 'per-room-double');
  assert.ok(typeof bcn.taxBasis === 'string' && bcn.taxBasis.length > 0);

  // New York on Dec 24 (Christmas holiday peak): old V2 $115/n -> AWS PI+MEM (~$284) x 1.42 holiday peak -> ~$400+/n!
  const nycJan = evPrior.prior({ code: 'NYC', cityId: 'new-york-us', countryCode: 'US', region: 'north-america' }, '2027-01-12', 'standard', 5);
  const nycXmas = evPrior.prior({ code: 'NYC', cityId: 'new-york-us', countryCode: 'US', region: 'north-america' }, '2026-12-24', 'standard', 5);
  assert.ok(nycJan.medianUsd >= 265 && nycJan.medianUsd <= 335, `NYC Jan expected ~284, got ${nycJan.medianUsd}`);
  assert.ok(nycXmas.medianUsd >= nycJan.medianUsd * 1.35, `NYC Dec-24 (${nycXmas.medianUsd}) must reflect holiday peak over Jan (${nycJan.medianUsd})`);
  assert.equal(isWinterHolidayDate('2026-12-24'), true);
  assert.equal(isWinterHolidayDate('2027-01-12'), false);

  // Porto + Madrid 8n [4,4]: old V2 = $600 USD (~C$828); V55 AWS PI+MEM = ~$887 USD (~C$1,224 vs actual live C$1,257.80!)
  const opo = evPrior.prior({ code: 'OPO', cityId: 'porto-pt', countryCode: 'PT', region: 'europe' }, '2027-01-05', 'standard', 4);
  const mad = evPrior.prior({ code: 'MAD', cityId: 'madrid-es', countryCode: 'ES', region: 'europe' }, '2027-01-09', 'standard', 4);
  const opoMad8nUsd = opo.medianUsd * 4 + mad.medianUsd * 4;
  assert.ok(opoMad8nUsd >= 840 && opoMad8nUsd <= 1050, `OPO+MAD 8n expected ~$887 USD (within ~3% of live C$1,258), got $${opoMad8nUsd}`);

  // Cartagena: PI (3* $100.2 = 1.54x) and MEM (1.01) disagree -> uncertainty sd widens cleanly, without over-inflating median!
  const ctg = evPrior.prior({ code: 'CTG', cityId: 'cartagena-co', countryCode: 'CO', region: 'latin-america' }, '2027-01-04', 'standard', 6);
  assert.ok(ctg.logSd >= 0.28, `CTG PI/MEM disagreement widens logSd (${ctg.logSd})`);
  assert.ok(ctg.medianUsd >= 65 && ctg.medianUsd <= 95, `CTG median stays accurate (~$79/n vs live $72/n), got ${ctg.medianUsd}`);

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
            nuiteeLiveRate: { sourceType: 'LIVE', privateRoom: true, amount: amt, currency: 'CAD', totalUsd: amt * 0.735, observedAt, checkin: stop.arrivalDate, checkout: stop.departureDate, payAtHotelAmount: 0, feesVerified: true, verifiedOccupancy: { adults: q.adults, children: q.children, rooms: q.rooms } }
          }
        };
      });
      return { tour: require('../../backend/services/domain/pricing/traveller-pricing').applyTravellerPricingToTour({ ...tour, stops }, q), summary: { applied: true } };
    };

    // Flag OFF: over-budget candidate fails cleanly.
    const offRes = await h.page({ budget: 2500, poolShow: '1' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_ADAPTIVE_REPAIR: 'off' },
      flights: flightsHook, hotels: hotelsHook
    });
    assert.equal(offRes.result.tours.length, 0, 'without adaptive repair, C$2,323 > C$2,250 fails');

    // Flag ON: trims 1 night, re-verifies return leg + stay live, passes within C$2,250!
    repairedLegChecked = false;
    const onRes = await h.page({ budget: 2500, poolShow: '1', flexibleDates: 'true' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_ADAPTIVE_REPAIR: 'on' },
      flights: flightsHook, hotels: hotelsHook
    });
    assert.equal(onRes.result.ok, true);
    assert.equal(onRes.result.tours.length, 1, 'adaptive repair rescues +3.2% over-budget multi-city trip');
    assert.equal(repairedLegChecked, true, 'trimmed return flight leg was re-verified live');
    assert.ok(onRes.result.tours[0].displayBudget.lineItems.exactTotal <= 2250, 'repaired trip strictly inside C$2,250 protected limit');
    assert.equal(onRes.result.diagnostics.adaptiveRepairs?.[0]?.outcome, 'repaired');

    // Fail-closed: if the repaired return leg fails live verification, NO unverified trip is displayed!
    const failRes = await h.page({ budget: 2500, poolShow: '1', adaptiveDuration: true }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_ADAPTIVE_REPAIR: 'on' },
      flights: (tour, q) => tour._v55Repaired ? { tour, summary: { applied: false, reason: 'ignav-no-fares' } } : h.quoteFlights(tour, q, 355),
      hotels: hotelsHook
    });
    assert.equal(failRes.result.tours.length, 0, 'failed repair never displays an unverified trip');
    assert.equal(failRes.result.diagnostics.adaptiveRepairs?.[0]?.outcome, 'rejected');

    const missingFees = await h.page({ budget: 2500, flexibleDates: true, startDate: '2027-03-01' }, {
      plannerV2Team: 'offline-team-fixture', env: { FARE_MAP_ADAPTIVE_REPAIR: 'on' }, flights: flightsHook,
      hotels(tour, query, options) {
        const result = hotelsHook(tour, query);
        if (options.requireRepairEvidence) delete result.tour.stops.at(-1).hotel.nuiteeLiveRate.feesVerified;
        return result;
      }
    });
    assert.equal(missingFees.result.tours.length, 0);
    assert.equal(missingFees.result.diagnostics.adaptiveRepairs?.[0]?.outcome, 'rejected');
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
  // GV-V55.1: FARE_MAP_DEADLINE_SCHEDULER is strictly scoped to the authenticated team lane (plannerV2Team);
  // public/non-team searches MUST ignore the flag even if set.
  let publicAttempts = 0;
  const pubDlRes = await h.page({ budget: 2500, poolShow: '1' }, {
    env: { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_DEADLINE_SCHEDULER: 'on', FARE_MAP_VERIFICATION_BUDGET: '20/9000' },
    flights: async (tour, q) => {
      publicAttempts++;
      if (publicAttempts <= 3) {
        await new Promise(r => setTimeout(r, 40));
        return { tour, summary: { applied: false, reason: 'ignav-no-fares' } };
      }
      return h.quoteFlights(tour, q, 300);
    },
    hotels: (tour, q) => h.quoteHotels(tour, q, 180)
  });
  assert.equal(pubDlRes.result.diagnostics.deadlineSchedulerSkipped || 0, 0, 'deadline scheduler stays inactive on public/non-team traffic');

  // Authenticated team lane: Round 1 fails 3 checks so Round 2 starts with < 9.0 s remaining and skips doomed 2-city checks.
  let flightAttempts = 0;
  const dlRes = await h.page({ budget: 2500, poolShow: '1' }, {
    plannerV2Team: 'offline-team-fixture',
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
  assert.ok((dlRes.result.diagnostics.deadlineSchedulerSkipped || 0) >= 1, 'deadline scheduler skipped 2-city candidates with < 9.5 s remaining on authenticated team lane');
});

// ---------------------------------------------------------------------------
// PART 3: GV-QUALITY-V55-R2 — Permanent Codex Independent Fault-Probe Tests
// ---------------------------------------------------------------------------

test('R2 Probe 1 (A1): Fixed-return and fixed-nights searches MUST NEVER be trimmed by adaptive repair', async () => {
  const realSearch = optimizer.search;
  let repairAttempted = false;
  try {
    optimizer.search = async (q, o) => {
      const r = await realSearch(q, o);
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
      if (tour._v55Repaired) repairAttempted = true;
      return h.quoteFlights(tour, q, 355);
    };
    const hotelsHook = (tour, q) => {
      const observedAt = new Date().toISOString();
      const stops = tour.stops.map(stop => ({
        ...stop,
        hotel: {
          ...stop.hotel, name: 'Private hotel', provider: 'nuitee', livePriceVerified: true,
          estimatedStayUsd: (stop.nights >= 4 ? 629 : 470) * 0.735, totalStayUsd: (stop.nights >= 4 ? 629 : 470) * 0.735,
          nuiteeLiveRate: { sourceType: 'LIVE', privateRoom: true, amount: stop.nights >= 4 ? 629 : 470, currency: 'CAD', totalUsd: (stop.nights >= 4 ? 629 : 470) * 0.735, observedAt, checkin: stop.arrivalDate, checkout: stop.departureDate, payAtHotelAmount: 0, feesVerified: true, verifiedOccupancy: { adults: q.adults, children: q.children, rooms: q.rooms } }
        }
      }));
      return { tour: require('../../backend/services/domain/pricing/traveller-pricing').applyTravellerPricingToTour({ ...tour, stops }, q), summary: { applied: true } };
    };

    for (const constraints of [
      {},
      { flexibleDates: 'false', adaptiveDuration: 'true' },
      { flexible: 'false', adaptiveDuration: true },
      { exactNights: 'true', flexibleDates: true },
      { dateMode: 'exact', departureDate: '2027-03-01', flexibleDates: true },
      { dates: 'exact', fromDate: '2027-03-01', flexibleDates: true },
      ...['returnDate', 'endDate', 'toDate'].map(k => ({ [k]: '2027-03-09', flexibleDates: true })),
      ...['nights', 'totalNights', 'tripNights', 'durationNights', 'tripLength'].map(k => ({ [k]: '8', flexibleDates: true }))
    ]) {
      const response = await h.page({ budget: 2500, poolShow: '1', ...constraints }, {
        plannerV2Team: 'offline-team-fixture', env: { FARE_MAP_ADAPTIVE_REPAIR: 'on' }, flights: flightsHook, hotels: hotelsHook
      });
      assert.equal(repairAttempted, false, JSON.stringify(constraints));
      assert.equal(response.result.tours.length, 0);
    }
    await h.page({ budget: 2500, flexibleDates: true }, {
      env: { FARE_MAP_ADAPTIVE_REPAIR: 'on' }, flights: flightsHook, hotels: hotelsHook
    });
    assert.equal(repairAttempted, false, 'a public request cannot opt into the team feature');
  } finally {
    optimizer.search = realSearch;
  }
});

test('R2 Probe 2 (A2): Expired hotel evidence is rejected at use time on warm-cache hits, failed refreshes, and prior()', async () => {
  const piStore = require('../../backend/services/domain/pricing/hotel-price-index/store');
  const hotelMemory = require('../../backend/services/domain/live-fares/hotel-price-memory');
  piStore._internal.reset();
  hotelMemory._internal.reset();

  const t0 = Date.parse('2026-12-08T12:00:00Z');
  const piEnv = { FARE_MAP_TABLE: 'tbl', PRICE_INDEX_STORAGE: 'on', PRICE_INDEX_PLANNING: 'on' };
  const ttlSec = Math.floor((t0 + 60_000) / 1000); // expires in 60 s (inside 10-min warm cache window!)
  let failDb = false;
  const mockDb = {
    async send() {
      if (failDb) throw new Error('ddb-unavailable');
      return {
        Items: [{
          pk: { S: 'PI#city' }, sk: { S: 'barcelona-es' },
          ttl: { N: String(ttlSec) }, collectedAt: { S: new Date(t0).toISOString() },
          summary: { S: JSON.stringify({ cityId: 'barcelona-es', levelRatio: 2.52, goodHotelMedianUsd: 189, byStars: { '3': 167 } }) }
        }]
      };
    }
  };
  const freshPi = await piStore.loadAll({ env: piEnv, dynamo: mockDb, clock: () => t0 });
  assert.equal(freshPi.get('barcelona-es').collectedAt, new Date(t0).toISOString());
  assert.equal(freshPi.get('barcelona-es').ttlMs, t0 + 60_000);
  let now = t0;
  const city = { code: 'BCN', cityId: 'barcelona-es', countryCode: 'ES', family: 'europe' };
  const prior = createV2HotelEvidencePrior({ basePrior: createHotelPrior({ baseNightly: () => 75 }),
    baseNightly: () => 75, priceIndex: freshPi, clock: () => now });
  const { buildInstance } = require('../../backend/services/domain/planner-v2/planner-instance');
  const planner = buildInstance({ origin: 'YYZ', dates: [], fareBook: {}, catalogue: [city], hotelPrior: prior, minTier: 'standard' });
  const quoted = planner.stay('BCN', '2027-01-12', 4);
  assert.equal(prior.prior(city, '2027-01-12').evidenceAgeDays.priceIndex, 0);
  now += 60_000;
  assert.equal(prior.prior(city, '2027-01-12').level, 'own-constant');
  assert.ok(planner.stay('BCN', '2027-01-12', 4).medianUsd < quoted.medianUsd);
  const oldRecord = { ...freshPi.get(city.cityId), collectedAt: '2022-01-01T00:00:00Z' };
  const stalePrior = createV2HotelEvidencePrior({ basePrior: createHotelPrior({ baseNightly: () => 75 }),
    baseNightly: () => 75, priceIndex: new Map([[city.cityId, oldRecord]]), clock: () => t0 });
  assert.equal(stalePrior.prior(city, '2027-01-12').level, 'own-constant');

  // 2 minutes later (still inside 10-min warm cache!): entry TTL has expired -> warm cache MUST drop it!
  const warmAfterExpiry = await piStore.loadAll({ env: piEnv, dynamo: mockDb, clock: () => t0 + 120_000 });
  assert.equal(warmAfterExpiry.size, 0, 'warm-cache hit MUST enforce item TTL at use time');

  // 15 minutes later (cache stale -> refresh attempted and FAILS): MUST NOT serve expired cached fallback!
  failDb = true;
  const failedRefresh = await piStore.loadAll({ env: piEnv, dynamo: mockDb, clock: () => t0 + 900_000 });
  assert.equal(failedRefresh.size, 0, 'failed refresh MUST NOT serve expired cached fallback');
  piStore._internal.reset();

  // Hotel memory: same check across 60d MAX_AGE_MS on warm cache and failed refresh!
  let failMemDb = false;
  const oldAt = t0 - 60 * 86400_000 + 10_000; // 10 seconds before 60d expiry
  const memDb = {
    async send() {
      if (failMemDb) throw new Error('ddb-unavailable');
      return { Item: { r_barcelona_es: { N: '2.5' }, n_barcelona_es: { N: '10' }, t_barcelona_es: { N: String(oldAt) } } };
    }
  };
  const mFresh = await hotelMemory.load({ env: { FARE_MAP_TABLE: 'tbl' }, dynamo: memDb, clock: () => t0 });
  assert.equal(mFresh.has('barcelona_es'), true);
  // 20 seconds later (inside 60 s warm cache, past 60d MAX_AGE_MS): MUST drop stale entry!
  const mWarmExpired = await hotelMemory.load({ env: { FARE_MAP_TABLE: 'tbl' }, dynamo: memDb, clock: () => t0 + 20_000 });
  assert.equal(mWarmExpired.size, 0, 'warm-cache hotelMemory MUST filter entries past 60d MAX_AGE_MS');
  failMemDb = true;
  const mFailedRefresh = await hotelMemory.load({ env: { FARE_MAP_TABLE: 'tbl' }, dynamo: memDb, clock: () => t0 + 120_000 });
  assert.equal(mFailedRefresh.size, 0, 'failed hotelMemory refresh MUST NOT return stale entries');
  hotelMemory._internal.reset();

  // Use-time check inside createV2HotelEvidencePrior directly: expired PI & expired MEM fall back cleanly to regional constant!
  const expiredPi = new Map([['barcelona-es', { cityId: 'barcelona-es', levelRatio: 2.52, byStars: { '3': 167 }, collectedAt: '2026-10-01T00:00:00Z' }]]);
  const expiredMem = new Map([['barcelona_es', { ratio: 2.5, n: 20, at: t0 - 90 * 86400_000 }]]);
  const basePrior = createHotelPrior({ baseNightly: () => 75, v55Calibration: false });
  const ev = createV2HotelEvidencePrior({ basePrior, baseNightly: () => 75, priceIndex: expiredPi, hotelRatios: expiredMem, clock: () => t0 });
  const p = ev.prior({ code: 'BCN', cityId: 'barcelona-es', countryCode: 'ES', region: 'europe' }, '2027-01-12', 'standard', 4);
  assert.equal(p.level, 'own-constant', 'expired PI and MEM must fall back cleanly to own regional constant');
  assert.equal(ev.stats().expiredPiSkipped, 1);
  assert.equal(ev.stats().expiredMemSkipped, 1);
});

test('R2 Probe 3 & 4 (A2): Exact check-in date cache keys in planner-instance AND per-night partial holiday scaling', () => {
  const { buildInstance } = require('../../backend/services/domain/planner-v2/planner-instance');
  const { createFareBook } = require('../../backend/services/domain/planner-v2/fare-book');
  const basePrior = createHotelPrior({ baseNightly: () => 100, v55Calibration: true });
  // Daily seasonality gives 1.35 on 2027-01-10 and 0.85 on 2027-01-13 (same month!).
  const pi = new Map([['porto-pt', { cityId: 'porto-pt', levelRatio: 1.0, byStars: { '3': 100 } }]]);
  const ev = createV2HotelEvidencePrior({
    basePrior, baseNightly: () => 100, priceIndex: pi,
    dailySeasonality: (_summary, day) => day === '2027-01-10' ? 1.35 : day === '2027-01-13' ? 0.85 : 1.0,
    holidayCalibration: true
  });
  const inst = buildInstance({
    origin: 'YYZ', dates: ['2027-01-10', '2027-01-13'], fareBook: createFareBook({ nowMs: NOW, home: 'YYZ' }),
    catalogue: [{ code: 'OPO', cityId: 'porto-pt', countryCode: 'PT', region: 'europe', minNights: 2, maxNights: 7, value: () => 1 }],
    hotelPrior: ev, query: { adults: 1 }, nowMs: NOW, minTier: 'standard'
  });
  const s10 = inst.stay('OPO', '2027-01-10', 4);
  const s13 = inst.stay('OPO', '2027-01-13', 4);
  assert.ok(s10.nightlyUsd > s13.nightlyUsd * 1.4, `same-month different check-in dates must not collide (${s10.nightlyUsd} vs ${s13.nightlyUsd})`);

  // Probe 4: Partial holiday stay (Dec 16 for 5 nights: 2 normal nights Dec 16-17 + 3 winter holiday nights Dec 18-20)
  const evHol = createV2HotelEvidencePrior({ basePrior, baseNightly: () => 100, priceIndex: pi, holidayCalibration: true });
  const dec10 = evHol.prior({ code: 'OPO', cityId: 'porto-pt', countryCode: 'PT', region: 'europe' }, '2026-12-10', 'standard', 5);
  const dec16 = evHol.prior({ code: 'OPO', cityId: 'porto-pt', countryCode: 'PT', region: 'europe' }, '2026-12-16', 'standard', 5);
  const dec24 = evHol.prior({ code: 'OPO', cityId: 'porto-pt', countryCode: 'PT', region: 'europe' }, '2026-12-24', 'standard', 5);
  assert.equal(dec10.holidayNights, 0);
  assert.equal(dec16.holidayNights, 3);
  assert.equal(dec24.holidayNights, 5);
  assert.ok(dec16.medianUsd > dec10.medianUsd * 1.20 && dec16.medianUsd < dec24.medianUsd * 0.92,
    `partial holiday stay (${dec16.medianUsd}) must sit strictly between regular (${dec10.medianUsd}) and full holiday (${dec24.medianUsd})`);
});

test('R2 Probe 5 & 6 (A3): Legacy V54 unresolved claims backfill AND interrupted reconciliation mirror cleanup', async () => {
  const oneJob = [{ from: 'MAD', to: 'OPO', month: '2027-03', kind: 'intercity' }];

  // Probe 5A: Legacy V54 run left an unresolved claim in runs/legacy-v54.json with NO unresolved-claims.json yet.
  const backend1 = memoryBackend(), store1 = calendarStore(backend1);
  await store1.writeJson('YTO', 'runs/legacy-v54.json', {
    runId: 'legacy-v54', origin: 'YYZ', storeOrigin: 'YTO',
    done: {}, claims: { 'MAD>OPO|2027-03': { at: new Date(NOW - 60_000).toISOString(), state: 'claimed-no-outcome', baseline: { cells: 0, digest: 'abc' } } }
  });
  const sNew = calSource();
  const rNew = await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'v55-new-run', jobs: oneJob, maxRequests: 1 },
    { env: CAL_ENV, store: store1, source: sNew, clock: () => NOW, getRemainingTimeInMillis: () => 85000 }
  );
  assert.equal(sNew.calls(), 0, 'legacy V54 unresolved claim auto-backfilled -> 0 duplicate sends on new runId');
  assert.deepEqual(rNew.crossRunAmbiguous, ['MAD>OPO|2027-03']);
  assert.equal(rNew.legacyBackfilledClaims, 1);

  // Probe 5B: Store WITHOUT listRunIds and WITH existing matrix data -> MUST fail closed until operator backfills!
  const backend2 = memoryBackend(), rawStore2 = calendarStore(backend2);
  await rawStore2.writeJson('YTO', 'runs/legacy-v54.json', {
    runId: 'legacy-v54', origin: 'YYZ', storeOrigin: 'YTO',
    done: {}, claims: { 'MAD>OPO|2027-03': { at: new Date(NOW - 60_000).toISOString(), state: 'claimed-no-outcome', baseline: { cells: 0, digest: 'abc' } } }
  });
  const noListStore = { ...rawStore2, listRunIds: async () => null };
  const sBlocked = calSource();
  const rBlocked = await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'v55-run', jobs: oneJob, maxRequests: 1 },
    { env: CAL_ENV, store: noListStore, source: sBlocked, clock: () => NOW, getRemainingTimeInMillis: () => 85000 }
  );
  assert.equal(rBlocked.ok, false);
  assert.equal(rBlocked.reason, 'calendar-legacy-claims-backfill-required');
  assert.equal(sBlocked.calls(), 0);
  // Neither an operator-supplied partial list nor an empty matrix can prove inventory completeness.
  const partial = await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', backfillLegacy: true, legacyRunIds: [] },
    { env: CAL_ENV, store: rawStore2, source: sBlocked, clock: () => NOW + 1000 }
  );
  assert.equal(partial.ok, false);
  assert.equal(await rawStore2.readJson('YTO', 'unresolved-claims.json'), null);
  // The supplied IDs must match the complete store listing.

  const bf = await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', backfillLegacy: true, legacyRunIds: ['legacy-v54'] },
    { env: CAL_ENV, store: rawStore2, source: sBlocked, clock: () => NOW + 1000, getRemainingTimeInMillis: () => 85000 }
  );
  assert.equal(bf.ok, true);
  assert.equal(bf.sent, 0);
  assert.equal(bf.imported.length, 1);

  // Probe 6: Interrupted reconciliation — mirror write fails -> failure is VISIBLE, and retrying reconcile RESUMES cleanup!
  const backend3 = memoryBackend(), store3 = calendarStore(backend3);
  const put3 = backend3.put.bind(backend3);
  let failMatrix = true, failMirror = false;
  backend3.put = async (k, ...rest) => {
    if (failMatrix && k.endsWith('matrix.json.gz')) throw Object.assign(new Error('slow'), { name: 'SlowDown' });
    if (failMirror && k.endsWith('unresolved-claims.json')) throw Object.assign(new Error('mirror-err'), { name: 'ServiceUnavailable' });
    return put3(k, ...rest);
  };
  await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'rec-int', jobs: oneJob, maxRequests: 1 },
    { env: CAL_ENV, store: store3, source: calSource(), clock: () => NOW, getRemainingTimeInMillis: () => 85000 }
  );
  failMatrix = false;
  failMirror = true;
  const rInt = await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'rec-int', reconcile: true, apply: true },
    { env: CAL_ENV, store: store3, source: calSource(), clock: () => NOW + 1000, getRemainingTimeInMillis: () => 85000 }
  );
  assert.equal(rInt.ok, false, 'mirror cleanup failure must be visible, never swallowed');
  assert.equal(rInt.reason, 'calendar-reconcile-mirror-cleanup-failed');
  assert.equal(rInt.mirrorCleanupError, 'ServiceUnavailable');
  // Retry once storage recovers -> resumes and cleans the mirror with 0 paid calls!
  failMirror = false;
  const rResume = await calJob.handler(
    { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'rec-int', reconcile: true, apply: true },
    { env: CAL_ENV, store: store3, source: calSource(), clock: () => NOW + 2000, getRemainingTimeInMillis: () => 85000 }
  );
  assert.equal(rResume.ok, true);
  assert.deepEqual(rResume.mirrorCleaned, ['MAD>OPO|2027-03']);
  const uAfter = await store3.readJson('YTO', 'unresolved-claims.json');
  assert.equal(uAfter.value.entries['MAD>OPO|2027-03'], undefined);
});

test('R2 Probe 7 (A4): Cross-invocation file-backed experiment budget enforces limits through generated-tour dispatch & beginSend', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-v55-exp-budget-'));
  const ledgerPath = path.join(tmpDir, 'cohort-ledger.json');
  try {
    // Invocation 1: cap at 2 Ignav, 2 Nuitee, 4 total. Reserve 2 Ignav via real budget1.
    const b1 = createExperimentBudget({ experimentId: 'cohort-1', maxIgnav: 2, maxNuitee: 2, maxTotal: 4, ledgerPath });
    assert.equal(b1.reserveSend('ignav', 'search-1').ok, true);
    assert.equal(b1.reserveSend('ignav', 'search-1').ok, true);

    // Invocation 2 (brand new instance reading same ledgerPath!): Ignav allowance is 0 -> getGeneratedTour MUST block pre-dispatch!
    const b2 = createExperimentBudget({ experimentId: 'cohort-1', maxIgnav: 2, maxNuitee: 2, maxTotal: 4, ledgerPath });
    let providerCalled = false;
    const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
    const oldFlag = process.env.ENABLE_GENERATED_TOUR_651A;
    process.env.ENABLE_GENERATED_TOUR_651A = 'true';
    try {
      const blocked = await getGeneratedTour({ ...h.QUERY, budget: 2500 }, {
        env: h.BASE_ENV,
        plannerV2Team: 'offline-team-fixture', experimentBudget: b2,
        applyIgnavLiveFares: () => { providerCalled = true; return h.quoteFlights(); },
        applyNuiteeLiveStays: () => { providerCalled = true; return h.quoteHotels(); }
      });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.reason, 'experiment-ignav-allowance-exhausted');
      assert.equal(blocked.diagnostics.experimentBlockedPreDispatch, true);
      assert.equal(providerCalled, false, 'pre-dispatch guard blocked BEFORE any provider call');
    } finally {
      if (oldFlag === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A; else process.env.ENABLE_GENERATED_TOUR_651A = oldFlag;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R2 Probe 8 (A5): Pre-send shared-flight cancellation blocks before upstream admission when sole waiter aborts, and promotes active waiter', async () => {
  fareCache._internal.memory.clear();
  const env = { ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline-key', IGNAV_FARE_COALESCE: 'on', FARE_MAP_TABLE: 'tbl' };
  const reqGuard = ignav._internal.createGuard();

  // Probe 8A: Sole waiter aborts DURING async readShared BEFORE upstream admission -> 0 upstream fetches!
  let releaseSharedRead, upstreamCalls = 0;
  const slowDynamo = {
    send: () => new Promise(resolve => { releaseSharedRead = () => resolve({}); })
  };
  const fetchFn = async () => {
    upstreamCalls++;
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({
        observed_at: new Date().toISOString(),
        itineraries: [{ ignav_id: 'ig-pre-1', price: { amount: 400, currency: 'CAD', status: 'verified' }, outbound: { carrier: 'AC', duration_minutes: 300, stops: 0, segments: [{ departure: { airport: 'YYZ', local_time: '2027-02-10T10:00:00' }, arrival: { airport: 'LIS', local_time: '2027-02-10T20:00:00' } }] } }]
      })
    };
  };
  const makeVer = (ac, onBegin = () => {}) => ({
    signal: ac.signal,
    remainingMs: () => ac.signal.aborted ? 0 : 10000,
    stopReason: () => ac.signal.aborted ? 'verification-deadline' : null,
    cache: () => {},
    beginSend(p) {
      if (ac.signal.aborted) return { blocked: 'verification-deadline' };
      onBegin(p);
      return { headers: () => {}, finish: () => {} };
    }
  });

  const acSole = new AbortController();
  const pSole = fareCache.searchOneWayCached(
    { origin: 'YYZ', destination: 'LIS', departureDate: '2027-02-10', adults: 1, currency: 'CAD' },
    { env, fetchFn, cacheDynamo: slowDynamo, requestGuard: reqGuard, verification: makeVer(acSole) }
  );
  await new Promise(r => setImmediate(r));
  acSole.abort(); // Aborts BEFORE readShared completes!
  releaseSharedRead();
  const rSole = await pSole;
  assert.equal(rSole.ok, false);
  assert.equal(rSole.reason, 'verification-deadline');
  await new Promise(r => setTimeout(r, 15));
  assert.equal(upstreamCalls, 0, 'aborted sole waiter MUST block pre-send with 0 upstream Ignav calls');

  // Probe 8B: Initiator A aborts during readShared while joined waiter B is active -> B is promoted as beginSend sponsor and succeeds!
  fareCache._internal.memory.clear();
  upstreamCalls = 0;
  let sponsorUsed = null;
  const acA = new AbortController(), acB = new AbortController();
  const input2 = { origin: 'YYZ', destination: 'LIS', departureDate: '2027-02-12', adults: 1, currency: 'CAD' };
  const pA = fareCache.searchOneWayCached(input2, { env, fetchFn, cacheDynamo: slowDynamo, requestGuard: reqGuard, verification: makeVer(acA, () => { sponsorUsed = 'A'; }) });
  const pB = fareCache.searchOneWayCached(input2, { env, fetchFn, cacheDynamo: slowDynamo, requestGuard: reqGuard, verification: makeVer(acB, () => { sponsorUsed = 'B'; }) });
  await new Promise(r => setImmediate(r));
  acA.abort();
  releaseSharedRead();
  const [rA, rB] = await Promise.all([pA, pB]);
  assert.equal(rA.ok, false);
  assert.equal(rB.ok, true, 'joined waiter B must succeed when initiator A aborted pre-send');
  assert.equal(rB.fromCoalesced, true);
  assert.equal(sponsorUsed, 'B', 'active joined waiter B was promoted as beginSend sponsor');
  assert.equal(upstreamCalls, 1);
});

test('R2 Probe 9 (A6): Legacy AeroDataBox rows without monthStats stay unknown (no cross-month timing leak) & validateDerivedDataset catches raw fields', () => {
  const legacyDs = {
    schema: 'gv-schedule-route-stats-v1',
    derivedAt: '2026-12-08T00:00:00Z',
    expiresAt: '2027-06-01T00:00:00Z',
    coverage: [{ airport: 'YYZ', days: ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16', '2027-01-17'], fullWeek: true }],
    routes: [{
      from: 'YYZ', to: 'LIS', fullWeekCovered: true, frequency: 'infrequent', daysWithService: 2,
      // Pooled March late-night/early-morning times on a legacy row WITHOUT monthStats:
      departuresLocal: ['04:15'], arrivalsLocal: ['01:30'], minDurationMin: 1100, minArrivalDayOffset: 1,
      months: [{ month: '2027-01', coveredDays: 7, daysWithService: 7, operations: 7, fullMonthCovered: false }],
      expiresAt: '2027-06-01T00:00:00Z'
    }]
  };
  const idx = si.indexStats(legacyDs);
  const now = Date.parse('2026-12-20T00:00:00Z');
  const scr = si.scoreLeg({ from: 'YYZ', to: 'LIS', date: '2027-01-12', shortTrip: true }, idx, { now });
  assert.equal(scr.status, 'unknown', 'legacy row without monthStats must NOT leak pooled timing onto January');
  assert.equal(scr.score, 0);
  assert.equal(si.scheduleArrivalOffset('YYZ', 'LIS', idx, { now, date: '2027-01-12' }), null);
  assert.equal(si.validateDerivedDataset(legacyDs, { now, requirePeriodStats: true }).ok, false);

  // Artifact with raw flight fields MUST fail validation and loadScheduleIndex returns null!
  const valid = structuredClone(legacyDs);
  const stats = { fullWeekCovered: true, frequency: 'daily', departuresLocal: ['08:55'],
    arrivalsLocal: ['09:42'], minDurationMin: 360, minArrivalDayOffset: 0, maxArrivalDayOffset: 1, operatorsCount: 2 };
  valid.routes[0].monthStats = { '2027-01': stats };
  assert.ok(si.loadScheduleIndex({}, { dataset: valid, now }));
  for (const patch of [
    { frequency: 'BANANA' }, { departuresLocal: ['98:99'] }, { arrivalsLocal: ['8:00'] },
    { operatorsCount: -1 }, { operatorsCount: 8 }, { minArrivalDayOffset: 99 }, { fullWeekCovered: false }
  ]) {
    const malformed = structuredClone(valid);
    Object.assign(malformed.routes[0].monthStats['2027-01'], patch);
    assert.equal(si.validateDerivedDataset(malformed, { now, requirePeriodStats: true }).ok, false);
    assert.equal(si.loadScheduleIndex({}, { dataset: malformed, now }), null);
  }
  const badCoverage = structuredClone(valid);
  badCoverage.coverage[0].days[0] = '2027-02-30';
  assert.equal(si.loadScheduleIndex({}, { dataset: badCoverage, now }), null);
  const rawContaminated = structuredClone(legacyDs);
  rawContaminated.routes[0].flightNumber = 'AC801';
  assert.equal(si.validateDerivedDataset(rawContaminated, { now }).ok, false);
  assert.equal(si.loadScheduleIndex({}, { dataset: rawContaminated, now }), null);
});

test('R2 Probe 10 (A6): --inventory-raw is strictly read-only and reports oversized, unreadable, and undeletable raw files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-v55-ro-inv-'));
  const capDir = path.join(tmpDir, 'captures');
  const scanDir = path.join(tmpDir, 'extra');
  fs.mkdirSync(capDir, { recursive: true });
  fs.mkdirSync(scanDir, { recursive: true });
  const expiredCap = path.join(capDir, 'YYZ_20261101.json');
  const expiredPkt = path.join(scanDir, 'old-pkt.json');
  const badJson = path.join(scanDir, 'corrupt.json');
  const bigJson = path.join(scanDir, 'huge.json');
  fs.writeFileSync(expiredCap, JSON.stringify({ meta: { fetchedAt: '2026-11-01T00:00:00Z', retainUntil: '2026-11-08T00:00:00Z' }, response: {} }));
  fs.writeFileSync(expiredPkt, JSON.stringify({ schema: 'gv-adb-offline-v1', asOf: '2026-11-01T00:00:00Z', captures: [{ fetchedAt: '2026-11-01T00:00:00Z' }] }));
  fs.writeFileSync(badJson, '{ not valid json');
  fs.writeFileSync(bigJson, JSON.stringify({ pad: 'x'.repeat(2048) }));
  try {
    const inv = await collectSchedules.main(
      ['--inventory-raw', '--captures-dir', capDir, '--purge-paths', scanDir],
      { log: () => {}, now: () => NOW, maxScanBytes: 1024 }
    );
    assert.equal(inv.readOnly, true);
    assert.equal(fs.existsSync(expiredCap), true, '--inventory-raw MUST NOT delete expired captures');
    assert.equal(fs.existsSync(expiredPkt), true, '--inventory-raw MUST NOT delete expired raw packets');
    assert.ok(inv.oversizedFiles.some(x => x.file.endsWith('huge.json')), 'oversized file reported');
    assert.ok(inv.unreadableFiles.some(x => x.file.endsWith('corrupt.json')), 'unreadable file reported');

    // Purge with failing unlinkSync MUST report undeletableFiles visibly!
    const purgeFail = await collectSchedules.main(
      ['--purge', '--captures-dir', capDir, '--purge-paths', scanDir],
      { log: () => {}, now: () => NOW, maxScanBytes: 1024, unlinkSync: () => { throw Object.assign(new Error('eperm'), { code: 'EACCES' }); } }
    );
    assert.ok(purgeFail.undeletableFiles.some(x => x.file.endsWith('old-pkt.json') && x.error === 'EACCES'), 'undeletable file reported');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R2 Probe 11 (A7): Lowest cost stays cheapest after upgrades AND preserved low-cost fallback is only replaced by strictly higher independent quality', async () => {
  // Two cards where Best Use receives top-up / repricing -> Lowest cost MUST still be strictly <= Best Use!
  let idx = 0;
  const res = await h.page({ budget: 2500, poolShow: '2' }, {
    env: { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on', FARE_MAP_BEST_USE_TOPUP: 'on', FARE_MAP_ADAPTIVE_UPGRADE: 'on' },
    flights: (tour, q) => h.quoteFlights(tour, q, idx++ === 0 ? 220 : 320),
    hotels: (tour, q) => h.quoteHotels(tour, q, 180)
  });
  assert.equal(res.result.tours.length, 2);
  const low = res.result.tours.find(t => t.tourRole === 'lowest-cost');
  const best = res.result.tours.find(t => t.tourRole === 'best-balance');
  assert.ok(low && best);
  assert.ok(low.displayBudget.lineItems.exactTotal <= best.displayBudget.lineItems.exactTotal,
    `Lowest cost (${low.displayBudget.lineItems.exactTotal}) MUST stay <= Best use (${best.displayBudget.lineItems.exactTotal}) after all upgrades`);
});


test('R3 calendar inventory walks every S3 page and refuses incomplete listings', async () => {
  const { s3Backend } = require('../../backend/services/domain/opportunities/opportunity-catalogue-store');
  class ListObjectsV2Command { constructor(input) { this.input = input; } }
  const inputs = [];
  const pages = [
    { IsTruncated: true, NextContinuationToken: 'next', Contents: [{ Key: 'fare-calendar/YTO/runs/old.json' }] },
    { IsTruncated: false, Contents: [{ Key: 'fare-calendar/YTO/runs/new.json' }] }
  ];
  const backend = s3Backend({ bucket: 'offline', sdk: { ListObjectsV2Command },
    client: { async send(cmd) { inputs.push(cmd.input); return pages.shift(); } } });
  const store = calendarStore(backend);
  assert.deepEqual(await store.listRunIds('YTO'), ['new', 'old']);
  assert.equal(inputs[0].Prefix, 'fare-calendar/YTO/runs/');
  assert.equal(inputs[1].ContinuationToken, 'next');
  pages.push({ IsTruncated: true });
  assert.equal(await store.listRunIds('YTO'), null);
});

test('R3 bounded runner meters the previously unmetered serving path across actual process restarts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-r3-spend-'));
  try {
    const { execFileSync } = require('node:child_process');
    const ledgerPath = path.join(dir, 'cohort.json');
    const script = `
      const { runSequentialExperiment } = require('./ops/planner-v2/run-v55-sequential-experiment.cjs');
      const { ARMS, buildCases, runArm } = require('./tests/performance/v55-quality-benchmark.cjs');
      const arm = {...ARMS[4], env: {...ARMS[4].env, FARE_MAP_VERIFICATION_BUDGET: ''}};
      const cases = buildCases().filter(c => c.id === 'LHR|4000|GBP|couple');
      const config = JSON.parse(process.argv[1]);
      let summary;
      runArm(arm, cases, 1, async (query, options) => {
        const run = await runSequentialExperiment({ ...config, experimentId: 'r3-fixture',
          cases: [{ id: 'london', query, options }] });
        summary = run.budget;
        return run.results[0];
      }).then(r => console.log(JSON.stringify({ row: r.rows[0], usage: summary.used })), e => {
        console.log(JSON.stringify({ error: e.message }));
      });
    `;
    const child = (file, caps, initialize) => JSON.parse(execFileSync(process.execPath, ['-e', script,
      JSON.stringify({ ledgerPath: file, caps, initialize })], { encoding: 'utf8' }).trim().split(/\r?\n/).at(-1));
    const caps = { maxIgnav: 8, maxNuitee: 1, maxTotal: 5 };
    const first = child(ledgerPath, caps, true);
    assert.deepEqual(first.usage, { ignav: 4, nuitee: 1, total: 5 });
    assert.equal(first.row.ignavHttpCalls, 4);
    assert.equal(first.row.nuiteeHttpCalls, 1);
    const restarted = child(ledgerPath, { maxIgnav: 20, maxNuitee: 20, maxTotal: 40 }, false);
    assert.deepEqual(restarted.usage, first.usage);
    assert.equal(restarted.row.ignavHttpCalls + restarted.row.nuiteeHttpCalls, 0);
    const zero = child(path.join(dir, 'zero.json'), { maxIgnav: 0, maxNuitee: 0, maxTotal: 0 }, true);
    assert.equal(zero.row.ignavHttpCalls + zero.row.nuiteeHttpCalls, 0);
    const persisted = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    for (const used of [{ ignav: 4, nuitee: 1 }, { ignav: 4, nuitee: 1, total: 1 }]) {
      fs.writeFileSync(ledgerPath, JSON.stringify({ ...persisted, used }));
      assert.match(child(ledgerPath, caps, false).error, /ledger.*invalid/);
    }
    fs.writeFileSync(ledgerPath + '.lock', '');
    assert.match(child(ledgerPath, caps, false).error, /EEXIST/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('R3 shared Ignav separates committed quota from sends and attributes a promoted sponsor', async () => {
  const env = { ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline', FARE_MAP_TABLE: 'offline',
    IGNAV_QUOTA_ENABLED: 'on', IGNAV_QUOTA_APPROVED: 'true', IGNAV_CONTROL_TABLE: 'quota-test',
    IGNAV_QUOTA_ACCOUNT: 'offline-account', IGNAV_QUOTA_PERIOD: 'monthly', IGNAV_QUOTA_PERIOD_START: '2026-11-09T00:00:00Z',
    IGNAV_QUOTA_DAILY: '670', IGNAV_QUOTA_BILLING: '4750', IGNAV_QUOTA_FARE_UNITS: '1', IGNAV_QUOTA_LINK_UNITS: '1',
    IGNAV_QUOTA_WARN_PERCENT: '50,80,95' };
  const { createSpendLedger } = require('../../backend/services/providers/shared/provider-quota');
  for (const join of [false, true]) {
    fareCache._internal.memory.clear();
    let entered, release, fetches = 0, commits = 0;
    const quotaStarted = new Promise(resolve => { entered = resolve; });
    const inFlight = new Promise(resolve => { release = resolve; });
    const shared = { env, cacheDynamo: { send: async () => ({}) }, quotaClock: () => NOW,
      quotaDynamo: { async send(cmd) {
        if (cmd.constructor.name === 'TransactWriteItemsCommand') {
          commits++;
          entered();
          await inFlight;
        }
        return {};
      } },
      requestGuard: ignav._internal.createGuard(),
      fetchFn: async () => { fetches++; return { ok: false, status: 503, text: async () => '' }; }
    };
    const a = new AbortController(), b = new AbortController();
    const aLedger = createSpendLedger(), bLedger = createSpendLedger();
    const aCounter = {}, bCounter = {};
    const verification = ac => ({ signal: ac.signal, beginSend: () => ({ headers() {}, finish() {} }), cache() {}, remainingMs: () => 5000 });
    const input = { origin: 'YYZ', destination: 'LIS', departureDate: '2027-03-12', adults: 1, currency: 'CAD' };
    const init = fareCache.searchOneWayCached(input, { ...shared, verification: verification(a), spendLedger: aLedger, counter: aCounter });
    await quotaStarted;
    const joined = join ? fareCache.searchOneWayCached(input, { ...shared, verification: verification(b), spendLedger: bLedger, counter: bCounter }) : null;
    a.abort();
    release();
    await init;
    if (joined) await joined;
    else await new Promise(resolve => setImmediate(resolve));
    assert.equal(commits, 1);
    assert.equal(fetches, join ? 1 : 0);
    assert.equal(aCounter.calls, undefined);
    assert.equal(aLedger.summary().ignav.reserved, 1);
    assert.equal(aLedger.summary().ignav.estimatedCostMicroUsd, 0);
    assert.equal(bCounter.calls, join ? 1 : undefined);
    assert.equal(bLedger.summary().ignav?.estimatedCostMicroUsd || 0, join ? 2000 : 0);
  }
});
