'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const test = require('node:test');

const acceptance = require('../../ops/global-expansion/v55-vs-v2-acceptance.cjs');
const gateway = require('../../backend/services/domain/schedules/gateway-connectivity-interface');
const ignavQuota = require('../../backend/services/providers/flights/ignav/ignav-quota');
const nuiteeQuota = require('../../backend/services/providers/stays/nuitee/nuitee-quota');
const scheduleIntelligence = require('../../backend/services/domain/schedules/schedule-intelligence');
const publicServing = require('../../backend/services/domain/planner-v2/public-serving');

const QUOTA_NOW = Date.parse('2027-02-02T09:00:00Z');
const QUOTA_ENV = Object.freeze({
  ENABLE_GENERATED_TOUR_651A: 'true',
  ENABLE_FARE_MAP_OPTIMIZER: 'true',
  ENABLE_IGNAV_FLIGHTS: 'true',
  IGNAV_API_KEY: 'offline-test-ignav-key',
  ENABLE_NUITEE_LIVE_STAYS: 'true',
  NUITEE_SECRET_ID: 'offline-test-nuitee-secret',
  IGNAV_QUOTA_ENABLED: 'on',
  IGNAV_QUOTA_APPROVED: 'true',
  IGNAV_CONTROL_TABLE: 'quota-test-table',
  IGNAV_QUOTA_ACCOUNT: 'offline-ignav-acct',
  IGNAV_QUOTA_PERIOD: 'monthly',
  IGNAV_QUOTA_PERIOD_START: '2027-01-31T09:00:00Z',
  IGNAV_QUOTA_DAILY: '670',
  IGNAV_QUOTA_BILLING: '4750',
  IGNAV_QUOTA_FARE_UNITS: '1',
  IGNAV_QUOTA_LINK_UNITS: '1',
  IGNAV_QUOTA_WARN_PERCENT: '50,80,95',
  NUITEE_QUOTA_ENABLED: 'on',
  NUITEE_QUOTA_APPROVED: 'true',
  NUITEE_CONTROL_TABLE: 'quota-test-table',
  NUITEE_QUOTA_ACCOUNT: 'offline-nuitee-acct',
  NUITEE_QUOTA_PERIOD: 'monthly',
  NUITEE_QUOTA_PERIOD_START: '2027-01-31T09:00:00Z',
  NUITEE_QUOTA_DAILY: '400',
  NUITEE_QUOTA_BILLING: '3000',
  NUITEE_QUOTA_POST_UNITS: '1',
  NUITEE_QUOTA_WARN_PERCENT: '50,80,95'
});

function createTransactionalQuotaDynamo(env = QUOTA_ENV, { exhaustedDaily = false } = {}) {
  const ignavFp = ignavQuota._internal.config(env).fingerprint;
  const nuiteeFp = nuiteeQuota.config(env).fingerprint;
  const fpByPrefix = {
    'IGNAVSTOP#': ignavFp,
    'NUITEESTOP#': nuiteeFp
  };
  const rows = new Map();
  const tokens = new Set();
  const db = {
    rows,
    tokens,
    transactions: 0,
    exhaustedDaily,
    usedFor(prefix, window = 'daily#') {
      const entry = [...rows.entries()].find(([k]) => k.startsWith(prefix) && k.includes(window));
      return Number(entry?.[1]?.used?.N || 0);
    },
    async send(command) {
      const name = command.constructor.name;
      const input = command.input;
      const keyId = k => `${k.pk.S}|${k.sk.S}`;
      if (name === 'GetItemCommand') return { Item: rows.get(keyId(input.Key)) };
      assert.equal(name, 'TransactWriteItemsCommand');
      db.transactions += 1;
      const items = input.TransactItems.map(t => t.ConditionCheck || t.Update);
      const ids = items.map(t => keyId(t.Key));
      const control = items[0];
      const stopPk = control.Key.pk.S;
      const expectedFp = Object.entries(fpByPrefix).find(([prefix]) => stopPk.startsWith(prefix))?.[1];
      const failed = [
        !expectedFp || expectedFp !== control.ExpressionAttributeValues[':config'].S,
        ...items.slice(1).map((u, i) => (i === 0 && db.exhaustedDaily) ||
          Number(rows.get(ids[i + 1])?.used?.N || 0) > Number(u.ExpressionAttributeValues[':room'].N))
      ];
      if (failed.some(Boolean)) {
        throw Object.assign(new Error('Transaction condition failed'), {
          name: 'TransactionCanceledException',
          CancellationReasons: failed.map(b => ({ Code: b ? 'ConditionalCheckFailed' : 'None' }))
        });
      }
      if (!tokens.has(input.ClientRequestToken)) {
        items.slice(1).forEach((u, i) => {
          const prev = Number(rows.get(ids[i + 1])?.used?.N || 0);
          const units = Number(u.ExpressionAttributeValues[':units'].N);
          rows.set(ids[i + 1], { used: { N: String(prev + units) } });
        });
        tokens.add(input.ClientRequestToken);
      }
      return {};
    }
  };
  return db;
}

// A schema-v2 schedule aggregate with exactly 5,544 routes (the retained dataset's size): real March 2027 service for
// the campaign markets, padded with well-formed routes to unknown airports. Written to a file and loaded through
// SCHEDULE_STATS_PATH, exactly as the runtime loads the packaged aggregate.
function writeScheduleFixture(dir) {
  const days = ['2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05', '2027-03-06', '2027-03-07',
    '2027-03-08', '2027-03-09', '2027-03-10', '2027-03-11', '2027-03-12', '2027-03-13', '2027-03-14'];
  const legs = [['YYZ', 'CUN'], ['YYZ', 'FLL'], ['YYZ', 'LIS'], ['YYZ', 'MAD'], ['YYZ', 'SOF'], ['YYZ', 'BUD'],
    ['LHR', 'LIS'], ['LHR', 'MAD'], ['LIS', 'MAD'], ['SOF', 'BUD'], ['MAD', 'LIS'], ['CUN', 'YYZ'], ['FLL', 'YYZ'],
    ['LIS', 'YYZ'], ['MAD', 'YYZ'], ['BUD', 'YYZ'], ['LIS', 'LHR'], ['MAD', 'LHR']];
  const airports = [...new Set(legs.flat())];
  const windows = airports.flatMap(airport => days.map(localDate => ({ airport, localDate, status: 'ok' })));
  const operations = [];
  for (const d of days) {
    for (const [from, to] of legs) {
      operations.push({ from, to, departureLocal: `${d}T10:00`, arrivalLocal: `${d}T14:00`, durationMin: 240, operator: 'AC', operatorResolved: true });
      operations.push({ from, to, departureLocal: `${d}T18:00`, arrivalLocal: `${d}T22:00`, durationMin: 240, operator: 'TP', operatorResolved: true });
    }
  }
  const derived = scheduleIntelligence.deriveRouteStats({
    operations, windows,
    provenance: { provider: 'aerodatabox', collectedFrom: days[0], collectedTo: days.at(-1), observedAt: '2026-12-09T06:00:00Z' },
    derivedAt: '2026-12-09T06:05:00Z', expiryDays: 90
  });
  const template = derived.routes.find(r => r.from === 'YYZ');
  const keys = new Set(derived.routes.map(r => r.from + '>' + r.to));
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (let i = 0; derived.routes.length < acceptance.RETAINED_SCHEDULE.routes; i++) {
    if (i >= 26 ** 3) throw new Error('schedule fixture ran out of airport codes');
    const to = letters[Math.floor(i / 676) % 26] + letters[Math.floor(i / 26) % 26] + letters[i % 26];
    const from = airports[i % airports.length];
    if (keys.has(from + '>' + to) || airports.includes(to)) continue;
    keys.add(from + '>' + to);
    derived.routes.push({ ...structuredClone(derived.routes.find(r => r.from === from) || template), from, to });
  }
  const migration = scheduleIntelligence.migrateDerivedDatasetToV2(derived, { now: Date.parse('2026-12-09T07:00:00Z'), migratedAt: derived.derivedAt });
  assert.equal(migration.ok, true, JSON.stringify(migration.errors || migration.reason));
  const file = path.join(dir, 'globevoy-derived-schedules-v2.json');
  const bytes = JSON.stringify(migration.dataset);
  fs.writeFileSync(file, bytes);
  return { file, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), routes: migration.dataset.routes.length };
}

function makeOfflineRoutesForPair(pair) {
  const origin = pair.query.origin;
  if (origin === 'LHR') {
    return async (from) => {
      if (from === 'LON' || from === 'LHR') {
        return [
          { origin: from, destination: 'LIS', departureDate: '2027-03-04', priceUsd: 110, price: 110, currency: 'USD', durationMinutes: 165, stops: 0 },
          { origin: from, destination: 'MAD', departureDate: '2027-03-04', priceUsd: 105, price: 105, currency: 'USD', durationMinutes: 145, stops: 0 }
        ];
      }
      if (from === 'LIS') {
        return [
          { origin: 'LIS', destination: 'LON', departureDate: '2027-03-10', priceUsd: 115, price: 115, currency: 'USD', durationMinutes: 165, stops: 0 },
          { origin: 'LIS', destination: 'MAD', departureDate: '2027-03-08', priceUsd: 60, price: 60, currency: 'USD', durationMinutes: 80, stops: 0 }
        ];
      }
      if (from === 'MAD') {
        return [
          { origin: 'MAD', destination: 'LON', departureDate: '2027-03-13', priceUsd: 110, price: 110, currency: 'USD', durationMinutes: 145, stops: 0 },
          { origin: 'MAD', destination: 'LON', departureDate: '2027-03-10', priceUsd: 110, price: 110, currency: 'USD', durationMinutes: 145, stops: 0 }
        ];
      }
      return [];
    };
  }
  if (pair.pairId === 'validated-air-market') {
    return async (from) => {
      if (from === 'YTO' || from === 'YYZ') {
        return [
          { origin: 'YTO', destination: 'SOF', departureDate: '2027-03-04', priceUsd: 380, price: 380, currency: 'USD', durationMinutes: 540, stops: 1 },
          { origin: 'YTO', destination: 'BUD', departureDate: '2027-03-04', priceUsd: 405, price: 405, currency: 'USD', durationMinutes: 540, stops: 1 }
        ];
      }
      if (from === 'SOF') {
        return [
          { origin: 'SOF', destination: 'BUD', departureDate: '2027-03-09', priceUsd: 75, price: 75, currency: 'USD', durationMinutes: 85, stops: 0 }
        ];
      }
      if (from === 'BUD') {
        return [
          { origin: 'BUD', destination: 'YTO', departureDate: '2027-03-14', priceUsd: 410, price: 410, currency: 'USD', durationMinutes: 570, stops: 1 },
          { origin: 'BUD', destination: 'YTO', departureDate: '2027-03-11', priceUsd: 410, price: 410, currency: 'USD', durationMinutes: 570, stops: 1 }
        ];
      }
      return [];
    };
  }
  // Toronto pairs: short-haul FLL/MIA/CUN for lower/family budgets, plus LIS/MAD for C$5,000
  const includeEurope = pair.query.budget >= 4000;
  return async (from) => {
    if (from === 'YTO' || from === 'YYZ') {
      return [
        { origin: 'YTO', destination: 'CUN', departureDate: '2027-03-04', priceUsd: 145, price: 145, currency: 'USD', durationMinutes: 245, stops: 0 },
        { origin: 'YTO', destination: 'FLL', departureDate: '2027-03-04', priceUsd: 115, price: 115, currency: 'USD', durationMinutes: 190, stops: 0 },
        ...(includeEurope ? [
          { origin: 'YTO', destination: 'LIS', departureDate: '2027-03-04', priceUsd: 360, price: 360, currency: 'USD', durationMinutes: 430, stops: 0 },
          { origin: 'YTO', destination: 'MAD', departureDate: '2027-03-04', priceUsd: 380, price: 380, currency: 'USD', durationMinutes: 460, stops: 0 }
        ] : [])
      ];
    }
    if (from === 'CUN') {
      return [{ origin: 'CUN', destination: 'YTO', departureDate: '2027-03-10', priceUsd: 150, price: 150, currency: 'USD', durationMinutes: 245, stops: 0 }];
    }
    if (from === 'FLL') {
      return [{ origin: 'FLL', destination: 'YTO', departureDate: '2027-03-10', priceUsd: 120, price: 120, currency: 'USD', durationMinutes: 190, stops: 0 }];
    }
    if (from === 'LIS') {
      return [
        { origin: 'LIS', destination: 'YTO', departureDate: '2027-03-12', priceUsd: 370, price: 370, currency: 'USD', durationMinutes: 460, stops: 0 },
        { origin: 'LIS', destination: 'MAD', departureDate: '2027-03-10', priceUsd: 65, price: 65, currency: 'USD', durationMinutes: 80, stops: 0 }
      ];
    }
    if (from === 'MAD') {
      return [
        { origin: 'MAD', destination: 'YTO', departureDate: '2027-03-16', priceUsd: 390, price: 390, currency: 'USD', durationMinutes: 480, stops: 0 },
        { origin: 'MAD', destination: 'YTO', departureDate: '2027-03-12', priceUsd: 390, price: 390, currency: 'USD', durationMinutes: 480, stops: 0 }
      ];
    }
    return [];
  };
}

function makeMockIgnavFetch(httpCounts) {
  return async (_url, init) => {
    httpCounts.ignav += 1;
    const body = JSON.parse(init.body || '{}');
    const from = body.origin;
    const to = body.destination;
    const dep = body.departure_date;
    const cur = body.market === 'GB' ? 'GBP' : 'CAD';
    const adults = Number(body.adults || 1);
    const children = Number(body.children || 0);
    const pax = adults + children;
    const transatlantic = (from === 'YYZ' || to === 'YYZ') && ['LIS', 'MAD', 'SOF', 'BUD'].includes(from === 'YYZ' ? to : from);
    const overnight = from === 'YYZ' && ['LIS', 'MAD', 'SOF', 'BUD'].includes(to);
    const arr = overnight ? new Date(Date.parse(dep) + 86400000).toISOString().slice(0, 10) : dep;
    const intraEu = ['LIS', 'MAD', 'SOF', 'BUD', 'LHR'].includes(from) && ['LIS', 'MAD', 'SOF', 'BUD', 'LHR'].includes(to);
    const basePerPax = intraEu ? 95 : transatlantic ? 490 : 170;
    const dur = intraEu ? 120 : transatlantic ? 490 : 210;
    const payload = {
      observed_at: new Date().toISOString(),
      origin: from,
      destination: to,
      departure_date: dep,
      adults,
      children,
      itineraries: [{
        ignav_id: `ignav-${from}-${to}-${dep}-${pax}`,
        price: { amount: basePerPax * pax, currency: cur, status: 'verified' },
        adults,
        children,
        outbound: {
          carrier: 'Air Canada',
          duration_minutes: dur,
          segments: [{
            marketing_carrier_code: 'AC',
            flight_number: '810',
            departure_airport: from,
            arrival_airport: to,
            departure_time_local: `${dep}T18:00:00`,
            arrival_time_local: `${arr}T09:00:00`,
            duration_minutes: dur
          }]
        }
      }]
    };
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
  };
}

function makeMockNuiteeFetch(httpCounts) {
  const COORDS = {
    sofia: { city: 'Sofia', country: 'BG', lat: 42.6951, lng: 23.3248 },
    budapest: { city: 'Budapest', country: 'HU', lat: 47.4979, lng: 19.0402 },
    lisbon: { city: 'Lisbon', country: 'PT', lat: 38.7223, lng: -9.1393 },
    madrid: { city: 'Madrid', country: 'ES', lat: 40.4168, lng: -3.7038 },
    cancun: { city: 'Cancun', country: 'MX', lat: 21.1619, lng: -86.8515 },
    'fort lauderdale': { city: 'Fort Lauderdale', country: 'US', lat: 26.1224, lng: -80.1373 }
  };
  return async (_url, init) => {
    httpCounts.nuitee += 1;
    const body = JSON.parse(init.body || '{}');
    const key = String(body.cityName || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    const meta = COORDS[key] || { city: body.cityName || 'Lisbon', country: body.countryCode || 'PT', lat: 38.7223, lng: -9.1393 };
    const cur = body.currency || 'CAD';
    const occ = (Array.isArray(body.occupancies) && body.occupancies[0]) || { adults: 1, children: [] };
    const adultCount = Number(occ.adults || 1);
    const childrenAges = Array.isArray(occ.children) ? occ.children : [];
    const childCount = childrenAges.length;
    const hid1 = `htl-${key.replace(/\s+/g, '-')}-01`;
    const hid2 = `htl-${key.replace(/\s+/g, '-')}-02`;
    const baseAmt = cur === 'GBP' ? 280 : 320;
    const upgradeAmt = cur === 'GBP' ? 390 : 450;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        hotels: [
          { id: hid1, name: `Grand Hotel ${meta.city}`, city: meta.city, country: meta.country, latitude: meta.lat, longitude: meta.lng, starRating: 4, rating: 8.3 },
          { id: hid2, name: `Premier Suites ${meta.city}`, city: meta.city, country: meta.country, latitude: meta.lat + 0.002, longitude: meta.lng + 0.002, starRating: 5, rating: 9.4 }
        ],
        data: [
          {
            hotelId: hid1,
            roomTypes: [{
              offerId: `off-${hid1}`,
              offerRetailRate: { amount: baseAmt, currency: cur },
              rates: [{
                name: 'Private Standard Room',
                adultCount,
                childCount,
                childrenAges,
                boardName: 'Room Only',
                retailRate: { total: [{ amount: baseAmt, currency: cur }], taxesAndFees: [] },
                cancellationPolicies: { refundableTag: 'RFN' }
              }]
            }]
          },
          {
            hotelId: hid2,
            roomTypes: [{
              offerId: `off-${hid2}`,
              offerRetailRate: { amount: upgradeAmt, currency: cur },
              rates: [{
                name: 'Private Deluxe Suite',
                adultCount,
                childCount,
                childrenAges,
                boardName: 'Bed and Breakfast',
                retailRate: { total: [{ amount: upgradeAmt, currency: cur }], taxesAndFees: [] },
                cancellationPolicies: { refundableTag: 'RFN' }
              }]
            }]
          }
        ]
      })
    };
  };
}

const t_cleanup = [];
test.after(() => { for (const dir of t_cleanup) fs.rmSync(dir, { recursive: true, force: true }); });

function makeApprovalFor(plan, overrides = {}) {
  return {
    schema: acceptance.APPROVAL_SCHEMA,
    approved: true,
    approvedBy: 'owner',
    planHash: plan.planHash,
    expiresAt: '2027-12-11T15:00:00Z',
    maxCombinedSends: 200,
    maxIgnavUsd: 0.40,
    serpapiSendsAuthorized: 0,
    nuiteeBillingApproved: true,
    publicServingOffConfirmed: true,
    ...overrides
  };
}

test('matched V55 vs V2 acceptance campaign enforces alternating pairs, spend ceilings, promoted flag scope, and fail-closed approval', () => {
  const plan = acceptance.buildCampaignPlan();
  assert.equal(plan.schema, acceptance.CAMPAIGN_SCHEMA);
  assert.equal(plan.approved, false);
  assert.equal(plan.executed, false);
  assert.equal(plan.publicServingDisabledDuringRun, true);
  assert.equal(plan.budgetFlexDisabled, true);
  assert.equal(plan.serpapiSendsAuthorized, 0);
  assert.equal(plan.totalRegisteredPairs, 6);
  assert.equal(plan.activePairsCount, 5);
  assert.equal(plan.deferredPairsCount, 1);
  assert.equal(plan.representativeCampaignComplete, false);
  assert.equal(plan.limits.scheduledSearches, 10);
  assert.equal(plan.limits.maxCombinedSends, 200);
  assert.equal(plan.limits.worstCaseIgnavUsd, 0.4);
  assert.equal(plan.limits.maxSerpapiSends, 0);

  // Arm order must alternate across pairs
  assert.deepEqual(plan.pairs[0].armOrder, ['v55', 'v2']);
  assert.deepEqual(plan.pairs[1].armOrder, ['v2', 'v55']);
  assert.deepEqual(plan.pairs[2].armOrder, ['v55', 'v2']);
  assert.deepEqual(plan.pairs[3].armOrder, ['v2', 'v55']);
  assert.deepEqual(plan.pairs[4].armOrder, ['v55', 'v2']);

  // Both arm configs enforce 20-send cap and keep public serving, flex, and SerpApi off
  for (const arm of ['v55', 'v2']) {
    const env = plan.armConfigs[arm].env;
    assert.equal(env.PLANNER_V2, 'on');
    assert.equal(env.FARE_MAP_VERIFICATION_BUDGET, '20');
    assert.equal(env.PUBLIC_V2_SERVING, 'off');
    assert.equal(env.EXPERIENCE_PORTFOLIO_FLEX_V56, 'off');
    assert.equal(env.SERPAPI_DISCOVERY, 'off');
    assert.equal(env.SERPAPI_EXPLORE, 'off');
  }
  assert.equal(plan.armConfigs.v55.env.EXPERIENCE_PORTFOLIO_V56, 'off');
  assert.equal(plan.armConfigs.v55.env.REGISTRY_EXPANSION_PROMOTED_V56, 'off');
  assert.equal(plan.armConfigs.v2.env.EXPERIENCE_PORTFOLIO_V56, 'on');
  assert.equal(plan.armConfigs.v2.env.CATALOGUE_OVERLAY_C2_V56, 'on');
  assert.equal(plan.armConfigs.v2.env.GATEWAY_DISCOVERY_V56, 'on');
  assert.equal(plan.armConfigs.v2.env.REGISTRY_EXPANSION_PROMOTED_V56, 'on');

  // The V2 arm is the public serving lane with guest and member audiences; V55 stays the team control
  assert.equal(plan.armConfigs.v55.lane, 'team-v55');
  assert.equal(plan.armConfigs.v2.lane, 'public-v2');
  assert.equal(plan.v2ServingLane, 'public-v2');
  assert.equal(plan.stopOnCriticalFailure, true);
  assert.equal(plan.promotedDestinations, 21);
  assert.deepEqual(plan.pairs.filter(p => p.ready).map(p => [p.audience, p.query.poolShow]),
    [['guest', '1'], ['member', '3'], ['member', '3'], ['guest', '1'], ['member', '3']]);
  // The retained schedule aggregate is pinned in the signed plan and loaded through SCHEDULE_STATS_PATH
  assert.deepEqual(plan.scheduleDataset, { routes: 5544, sha256: acceptance.RETAINED_SCHEDULE.sha256, setting: 'SCHEDULE_STATS_PATH' });
  const otherSchedule = acceptance.buildCampaignPlan({ scheduleSha256: 'a'.repeat(64) });
  assert.notEqual(otherSchedule.planHash, plan.planHash, 'another schedule file needs its own approval');
  assert.throws(() => acceptance.buildCampaignPlan({ scheduleSha256: 'not-a-hash' }));

  const now = Date.parse('2026-12-10T15:00:00Z');
  const validApproval = makeApprovalFor(plan);
  assert.equal(acceptance.validateCampaignApproval(plan, validApproval, now).maxCombinedSends, 200);

  // Reject missing/tampered/over-cap approvals
  assert.throws(() => acceptance.validateCampaignApproval(plan, null, now));
  assert.throws(() => acceptance.validateCampaignApproval(plan, { ...validApproval, approved: false }, now));
  assert.throws(() => acceptance.validateCampaignApproval(plan, { ...validApproval, planHash: 'wrong' }, now));
  assert.throws(() => acceptance.validateCampaignApproval(plan, { ...validApproval, maxCombinedSends: 241 }, now));
  assert.throws(() => acceptance.validateCampaignApproval(plan, { ...validApproval, serpapiSendsAuthorized: 1 }, now));
  assert.throws(() => acceptance.validateCampaignApproval(plan, { ...validApproval, nuiteeBillingApproved: false }, now));
  assert.throws(() => acceptance.validateCampaignApproval(plan, { ...validApproval, expiresAt: '2026-12-10T14:00:00Z' }, now));
});

test('strict evaluator rejects empty, missing, malformed, unexecuted, unverified, out-of-order, and misattributed arm payloads', () => {
  const plan = acceptance.buildCampaignPlan();
  const pair = plan.pairs[1]; // tor-5000-solo, armOrder: ['v2', 'v55'], protected ceiling = 4500 CAD
  const goodV55 = {
    executed: true,
    ok: true,
    arm: 'v55',
    orderIndex: 1,
    sends: { ignav: 11, nuitee: 8, combined: 19, serpapi: 0 },
    checks: 4,
    latencyMs: 12000,
    lane: 'team-v55',
    engineAttribution: { arm: 'v55', plannerV2Mode: 'on', portfolioMode: 'absent', promotedDestinationsActive: false },
    diagnostics: { plannerV2: { mode: 'on', team: true } },
    tours: [
      { tourRole: 'best-balance', liveVerified: true, currency: 'CAD', displayBudget: { lineItems: { exactTotal: 3800 }, currency: 'CAD' }, stops: [{ cityId: 'madrid-es' }] }
    ]
  };
  const goodV2 = {
    executed: true,
    ok: true,
    arm: 'v2',
    orderIndex: 0,
    sends: { ignav: 11, nuitee: 8, combined: 19, serpapi: 0 },
    checks: 4,
    latencyMs: 11500,
    lane: 'public-v2',
    publicV2: { audience: 'member', portfolio: true },
    engineAttribution: { arm: 'v2', plannerV2Mode: 'on', portfolioMode: 'on', promotedDestinationsActive: true, promotedDestinationsCount: 21 },
    diagnostics: { plannerV2: { mode: 'on', promotedDestinations: 21, destinationIntelligence: {
      c2: true, gatewaySchedule: true, scheduleRoutes: 5544, usage: { scored: 6, gatewayAdjusted: 2, onwardAdjusted: 0, c2Adjusted: 3 } } } },
    tours: [
      { portfolioRole: 'balanced-experience', bookingEvidence: 'signed', liveVerified: true, currency: 'CAD', displayBudget: { lineItems: { exactTotal: 2200 }, currency: 'CAD' }, stops: [{ cityId: 'lisbon-pt' }] },
      { portfolioRole: 'maximum-savings', bookingEvidence: 'signed', liveVerified: true, currency: 'CAD', displayBudget: { lineItems: { exactTotal: 1500 }, currency: 'CAD' }, stops: [{ cityId: 'chicago-us' }] },
      { portfolioRole: 'comfort-upgrade', bookingEvidence: 'signed', liveVerified: true, originalVerifiedBaseline: { exactTotalDisplay: 2200 }, currency: 'CAD', displayBudget: { lineItems: { exactTotal: 2550 }, currency: 'CAD' }, stops: [{ cityId: 'lisbon-pt' }] },
      { portfolioRole: 'maximum-adventure', bookingEvidence: 'signed', liveVerified: true, currency: 'CAD', displayBudget: { lineItems: { exactTotal: 3900 }, currency: 'CAD' }, stops: [{ cityId: 'lisbon-pt' }, { cityId: 'madrid-es' }] }
    ]
  };
  const okPair = acceptance.evaluatePairResult(pair, goodV55, goodV2);
  assert.equal(okPair.ok, true, JSON.stringify(okPair));
  assert.equal(okPair.combinedPairSends, 38);

  // 1. Missing / null / malformed payload -> FAIL
  assert.equal(acceptance.evaluateArmPayload(pair, 'v2', null).ok, false);
  assert.equal(acceptance.evaluateArmPayload(pair, 'v2', 'not-an-object').ok, false);

  // 2. Empty tours: [] -> FAIL (no false pass!)
  const emptyV2 = { ...structuredClone(goodV2), tours: [] };
  const emptyRes = acceptance.evaluateArmPayload(pair, 'v2', emptyV2);
  assert.equal(emptyRes.ok, false);
  assert.ok(emptyRes.issues.includes('empty-recommendations'));

  // 3. Unexecuted or failed arm -> FAIL
  assert.equal(acceptance.evaluateArmPayload(pair, 'v55', { ...structuredClone(goodV55), executed: false }).ok, false);
  assert.equal(acceptance.evaluateArmPayload(pair, 'v55', { ...structuredClone(goodV55), ok: false }).ok, false);

  // 4. Misattributed arm (v55 with portfolioRole or v2 without portfolioMode) -> FAIL
  const misV55 = structuredClone(goodV55);
  misV55.tours[0].portfolioRole = 'balanced-experience';
  assert.equal(acceptance.evaluateArmPayload(pair, 'v55', misV55).ok, false);

  const misV2 = structuredClone(goodV2);
  misV2.engineAttribution.portfolioMode = 'off';
  assert.equal(acceptance.evaluateArmPayload(pair, 'v2', misV2).ok, false);

  // 5. Unverified tour -> FAIL
  const unverified = structuredClone(goodV55);
  unverified.tours[0].liveVerified = false;
  assert.equal(acceptance.evaluateArmPayload(pair, 'v55', unverified).ok, false);

  // 6. Wrong execution order -> FAIL
  const swapped = acceptance.evaluatePairResult(pair, { ...goodV55, orderIndex: 0 }, { ...goodV2, orderIndex: 1 });
  assert.equal(swapped.ok, false);
  assert.ok(swapped.issues.includes('arm-execution-order-mismatch'));

  // 7. Over protected budget, over send cap, missing Comfort baseline -> FAIL
  const badV2 = structuredClone(goodV2);
  badV2.sends.ignav = 13;
  badV2.sends.combined = 21;
  badV2.tours[3].displayBudget.lineItems.exactTotal = 4600;
  delete badV2.tours[2].originalVerifiedBaseline;
  const badRes = acceptance.evaluatePairResult(pair, goodV55, badV2);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.treatment.issues.includes('provider-send-cap-exceeded'));
  assert.ok(badRes.treatment.issues.includes('protected-budget-violation:maximum-adventure'));
  assert.ok(badRes.treatment.issues.includes('comfort-upgrade-missing-baseline'));

  // 7b. Public lane evidence comes from the served result, never from flags: each gap is its own failure
  const issuesFor = (arm, mutate) => {
    const payload = structuredClone(arm === 'v2' ? goodV2 : goodV55);
    mutate(payload);
    return acceptance.evaluateArmPayload(pair, arm, payload).issues;
  };
  assert.ok(issuesFor('v2', p => { p.lane = 'team-v55'; }).includes('wrong-serving-lane'));
  assert.ok(issuesFor('v2', p => { delete p.publicV2; }).includes('public-v2-lane-not-served'));
  assert.ok(issuesFor('v2', p => { p.publicV2.audience = 'guest'; }).includes('public-v2-lane-not-served'));
  assert.ok(issuesFor('v2', p => { p.diagnostics.plannerV2.destinationIntelligence.c2 = false; }).includes('c2-overlay-not-applied'));
  assert.ok(issuesFor('v2', p => { p.diagnostics.plannerV2.destinationIntelligence.gatewaySchedule = false; }).includes('gateway-schedule-not-loaded'));
  assert.ok(issuesFor('v2', p => { p.diagnostics.plannerV2.destinationIntelligence.scheduleRoutes = 120; }).includes('retained-schedule-not-loaded'));
  assert.ok(issuesFor('v2', p => { p.diagnostics.plannerV2.destinationIntelligence.usage.scored = 0; }).includes('gateway-ranking-not-consulted'));
  assert.ok(issuesFor('v2', p => { delete p.diagnostics.plannerV2.destinationIntelligence; }).includes('retained-schedule-not-loaded'));
  assert.ok(issuesFor('v2', p => { p.engineAttribution.promotedDestinationsCount = 0; }).includes('promoted-destinations-missing'));
  assert.ok(issuesFor('v2', p => { delete p.tours[1].bookingEvidence; }).includes('missing-booking-evidence:maximum-savings'));
  assert.ok(issuesFor('v2', p => { p.engineAttribution.portfolioMode = 'absent'; }).includes('v2-portfolio-not-active'));
  assert.ok(issuesFor('v2', p => { p.engineAttribution.plannerV2Mode = 'absent'; }).includes('planner-v2-not-active'));
  assert.ok(issuesFor('v55', p => { p.publicV2 = { audience: 'member', portfolio: true }; }).includes('v55-unexpected-public-v2'));
  assert.ok(issuesFor('v55', p => { p.diagnostics.plannerV2.destinationIntelligence = { c2: true }; }).includes('v55-unexpected-destination-intelligence'));

  // 8. Campaign-level evaluator rejects unexecuted / incomplete / missing-quota / stopped runs
  const stopped = acceptance.evaluateCampaignResult(plan, {
    executed: true, planHash: plan.planHash, persistentQuotaEnforced: true,
    stoppedEarly: { pairId: 'tor-1500-solo', arm: 'v55', issues: ['empty-recommendations'] }, pairs: []
  });
  assert.equal(stopped.ok, false);
  assert.ok(stopped.issues.includes('campaign-stopped:tor-1500-solo:v55'));
  const incompleteCampaign = acceptance.evaluateCampaignResult(plan, {
    executed: false,
    planHash: plan.planHash,
    persistentQuotaEnforced: false,
    pairs: []
  });
  assert.equal(incompleteCampaign.ok, false);
  assert.ok(incompleteCampaign.issues.includes('campaign-not-executed'));
  assert.ok(incompleteCampaign.issues.includes('persistent-quota-not-enforced'));
});

test('executeCampaign runs all 5 active pairs (10 searches) end-to-end: V55 team control vs the public V2 serving lane (guest + member), retained schedule via SCHEDULE_STATS_PATH, <=200 sends, transactional persistent quotas', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-v55-v2-exec-'));
  const schedule = writeScheduleFixture(tmpDir);
  assert.equal(schedule.routes, 5544);
  const plan = acceptance.buildCampaignPlan({ scheduleSha256: schedule.sha256 });
  const approval = makeApprovalFor(plan);
  const quotaDb = createTransactionalQuotaDynamo(QUOTA_ENV);
  const httpCounts = { ignav: 0, nuitee: 0 };
  const ledgerPath = path.join(tmpDir, 'campaign-ledger.json');
  const outPath = path.join(tmpDir, 'campaign-run.json');

  try {
    const result = await acceptance.executeCampaign({
      plan,
      approval,
      env: QUOTA_ENV,
      ledgerPath,
      outPath,
      now: QUOTA_NOW,
      scheduleStatsPath: schedule.file,
      quotaDynamo: quotaDb,
      quotaClock: () => QUOTA_NOW,
      fareMapOptions: (pair, _arm, armEnv) => ({ env: armEnv, readRoutes: makeOfflineRoutesForPair(pair) }),
      fetchFn: makeMockIgnavFetch(httpCounts),
      fetch: makeMockNuiteeFetch(httpCounts),
      getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_test_key' }),
      fareCache: false
    });

    assert.equal(result.executed, true);
    assert.equal(result.persistentQuotaEnforced, true);
    assert.equal(result.evaluation.ok, true, JSON.stringify(result.evaluation, null, 2));
    assert.equal(result.evaluation.executedSearches, 10);
    assert.ok(result.evaluation.totalCombinedSends > 0 && result.evaluation.totalCombinedSends <= 200);
    assert.equal(result.evaluation.totalSerpapiSends, 0);

    // Exact alternating execution order across all 5 active pairs (10 searches)
    assert.deepEqual(
      result.executionOrder.map(x => `${x.pairId}:${x.arm}`),
      [
        'tor-1500-solo:v55', 'tor-1500-solo:v2',
        'tor-5000-solo:v2', 'tor-5000-solo:v55',
        'tor-2500-family:v55', 'tor-2500-family:v2',
        'lon-4000-couple:v2', 'lon-4000-couple:v55',
        'validated-air-market:v55', 'validated-air-market:v2'
      ]
    );

    // The retained-size aggregate was loaded through SCHEDULE_STATS_PATH before any send ...
    assert.equal(result.completed, true);
    assert.equal(result.stoppedEarly, undefined);
    assert.deepEqual({ routes: result.schedule.routes, sha256: result.schedule.sha256 }, { routes: 5544, sha256: schedule.sha256 });
    // ... and changed the public V2 order (gateway/onward bonuses counted by the runtime ranker).
    assert.ok(result.evaluation.gatewayAdjusted > 0, 'retained schedule must adjust the V2 ranking');

    // Arm attribution integrity across every pair: V55 is the team lane, V2 is the public serving lane
    for (const pairRun of result.pairs) {
      const pair = plan.pairs.find(p => p.pairId === pairRun.pairId);
      assert.equal(pairRun.arms.v55.lane, 'team-v55');
      assert.equal(pairRun.arms.v55.publicV2, undefined);
      assert.equal(pairRun.arms.v55.diagnostics.plannerV2.team, true);
      assert.equal(pairRun.arms.v55.diagnostics.plannerV2.destinationIntelligence, undefined);
      assert.equal(pairRun.arms.v2.lane, 'public-v2');
      assert.deepEqual(pairRun.arms.v2.publicV2, { audience: pair.audience, portfolio: true });
      assert.equal(pairRun.arms.v2.diagnostics.plannerV2.team, undefined, 'public lane must not use team access');
      const intel = pairRun.arms.v2.diagnostics.plannerV2.destinationIntelligence;
      assert.equal(intel.c2, true);
      assert.equal(intel.gatewaySchedule, true);
      assert.equal(intel.scheduleRoutes, 5544);
      assert.ok(intel.usage.scored > 0);
      assert.ok(pairRun.arms.v2.tours.every(t => typeof t.bookingEvidence === 'string' && t.bookingEvidence.length > 0));
      assert.equal(pairRun.arms.v55.engineAttribution.arm, 'v55');
      assert.ok(['off', 'absent'].includes(pairRun.arms.v55.engineAttribution.portfolioMode));
      assert.equal(pairRun.arms.v55.engineAttribution.promotedDestinationsActive, false);
      assert.equal(pairRun.arms.v55.tours.some(t => Boolean(t.portfolioRole)), false);

      assert.equal(pairRun.arms.v2.engineAttribution.arm, 'v2');
      assert.equal(pairRun.arms.v2.engineAttribution.portfolioMode, 'on');
      assert.equal(pairRun.arms.v2.engineAttribution.promotedDestinationsActive, true);
      assert.equal(pairRun.arms.v2.engineAttribution.promotedDestinationsCount, 21);
      assert.ok(pairRun.arms.v2.tours.every(t => Boolean(t.portfolioRole)));
    }

    // Pair 5 (validated-air-market): promoted Sofia is discovered and live-verified on V2, absent on V55
    const pair5 = result.pairs.find(p => p.pairId === 'validated-air-market');
    assert.equal(pair5.arms.v55.tours.some(t => (t.stops || []).some(s => s.cityId === 'gvdi-bg-sofia')), false);
    const v2SofiaTour = pair5.arms.v2.tours.find(t => (t.stops || []).some(s => s.cityId === 'gvdi-bg-sofia'));
    assert.ok(v2SofiaTour, 'expected promoted Sofia in Pair 5 V2 arm');
    assert.equal(v2SofiaTour.stops.find(s => s.cityId === 'gvdi-bg-sofia')?.hotel?.nuiteeLiveRate?.marketVerified, true);

    // Persistent DynamoDB transactional quota store MUST have debited real reservations for BOTH Ignav and Nuitee
    const ignavDbUsed = quotaDb.usedFor('IGNAV#', 'daily#');
    const nuiteeDbUsed = quotaDb.usedFor('NUITEE#', 'daily#');
    assert.ok(ignavDbUsed > 0 && ignavDbUsed === httpCounts.ignav, `expected DynamoDB Ignav quota ${ignavDbUsed} === HTTP ${httpCounts.ignav}`);
    assert.ok(nuiteeDbUsed > 0 && nuiteeDbUsed === httpCounts.nuitee, `expected DynamoDB Nuitee quota ${nuiteeDbUsed} === HTTP ${httpCounts.nuitee}`);
    assert.equal(ignavDbUsed + nuiteeDbUsed, result.evaluation.totalCombinedSends);

    // Atomic file-backed ledger and output file were written cleanly
    assert.ok(fs.existsSync(ledgerPath));
    assert.ok(fs.existsSync(outPath));
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    assert.equal(ledger.used.total, result.evaluation.totalCombinedSends);
    assert.equal(ledger.searches.length, 10);
    assert.deepEqual([...new Set(result.pairs.map(p => p.arms.v2.publicV2.audience))].sort(), ['guest', 'member']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('executeCampaign fails closed on missing persistent quota config and blocks sends when persistent DynamoDB quota is exhausted', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-v55-v2-quota-'));
  t_cleanup.push(tmpDir);
  const schedule = writeScheduleFixture(tmpDir);
  const plan = acceptance.buildCampaignPlan({ scheduleSha256: schedule.sha256 });
  const approval = makeApprovalFor(plan);

  // 1. Missing/disabled persistent quota config MUST reject before any search dispatch
  await assert.rejects(
    () => acceptance.executeCampaign({
      plan,
      approval,
      env: { ...QUOTA_ENV, IGNAV_QUOTA_ENABLED: 'off' },
      now: QUOTA_NOW
    }),
    /Persistent Ignav and Nuitee DynamoDB quota configuration is required/
  );

  // 2. Exhausted persistent DynamoDB quota MUST block provider HTTP calls and fail campaign evaluation (no false pass!)
  const exhaustedDb = createTransactionalQuotaDynamo(QUOTA_ENV, { exhaustedDaily: true });
  const httpCounts = { ignav: 0, nuitee: 0 };
  const exhaustedRes = await acceptance.executeCampaign({
    plan,
    approval,
    env: QUOTA_ENV,
    now: QUOTA_NOW,
    scheduleStatsPath: schedule.file,
    quotaDynamo: exhaustedDb,
    quotaClock: () => QUOTA_NOW,
    fareMapOptions: (pair, _arm, armEnv) => ({ env: armEnv, readRoutes: makeOfflineRoutesForPair(pair) }),
    fetchFn: makeMockIgnavFetch(httpCounts),
    fetch: makeMockNuiteeFetch(httpCounts),
    getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_test_key' }),
    fareCache: false
  });
  assert.equal(httpCounts.ignav, 0, 'exhausted persistent Ignav quota must block all Ignav HTTP sends');
  assert.equal(httpCounts.nuitee, 0, 'exhausted persistent Nuitee quota must block all Nuitee HTTP sends');
  assert.equal(exhaustedRes.evaluation.ok, false, 'exhausted campaign with zero verified trips MUST fail evaluation');
  // The first failed gate stops the campaign: no further searches are attempted.
  assert.equal(exhaustedRes.completed, false);
  assert.equal(exhaustedRes.executionOrder.length, 1);
  assert.equal(exhaustedRes.stoppedEarly.pairId, 'tor-1500-solo');
  assert.equal(exhaustedRes.stoppedEarly.arm, 'v55');
});

test('CLI --execute validates approval, enters the real metered execution path (no stub throw), and executes cleanly with mocked providers', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-v55-v2-cli-'));
  const schedule = writeScheduleFixture(tmpDir);
  const plan = acceptance.buildCampaignPlan({ scheduleSha256: schedule.sha256 });
  const approval = makeApprovalFor(plan);
  const approvalPath = path.join(tmpDir, 'approval.json');
  const ledgerPath = path.join(tmpDir, 'ledger.json');
  const outPath = path.join(tmpDir, 'out.json');
  const cliPath = path.resolve(__dirname, '../../ops/global-expansion/v55-vs-v2-acceptance.cjs');
  fs.writeFileSync(approvalPath, JSON.stringify(approval, null, 2));

  try {
    // 1. Real CLI without persistent quota env fails closed on quota gate (NOT a stub error)
    let stderr = '';
    let exitStatus = 0;
    try {
      execFileSync(process.execPath, [cliPath, '--execute', '--approval', approvalPath,
        '--schedule-stats', schedule.file, '--schedule-sha256', schedule.sha256], {
        env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      exitStatus = err.status;
      stderr = String(err.stderr || '');
    }
    assert.notEqual(exitStatus, 0);
    assert.match(stderr, /Persistent Ignav and Nuitee DynamoDB quota configuration is required/);

    // 2. Real CLI with offline preload mock executes all 5 pairs (10 searches) and writes evaluated JSON
    const preloadPath = path.join(tmpDir, 'preload-offline-providers.cjs');
    const repoRoot = path.resolve(__dirname, '../..').replace(/\\/g, '/');
    fs.writeFileSync(preloadPath, `
      'use strict';
      const generatedTour = require('${repoRoot}/backend/services/domain/tours/generated-tour');
      const ignavQuota = require('${repoRoot}/backend/services/providers/flights/ignav/ignav-quota');
      const nuiteeQuota = require('${repoRoot}/backend/services/providers/stays/nuitee/nuitee-quota');
      const origGetGeneratedTour = generatedTour.getGeneratedTour;
      const rows = new Map();
      const tokens = new Set();
      const fpByPrefix = {
        'IGNAVSTOP#': ignavQuota._internal.config(process.env).fingerprint,
        'NUITEESTOP#': nuiteeQuota.config(process.env).fingerprint
      };
      const mockQuotaDb = {
        async send(command) {
          const name = command.constructor.name;
          const input = command.input;
          const keyId = k => k.pk.S + '|' + k.sk.S;
          if (name === 'GetItemCommand') return { Item: rows.get(keyId(input.Key)) };
          const items = input.TransactItems.map(t => t.ConditionCheck || t.Update);
          const ids = items.map(t => keyId(t.Key));
          const expectedFp = Object.entries(fpByPrefix).find(([p]) => items[0].Key.pk.S.startsWith(p))?.[1];
          const failed = [!expectedFp || expectedFp !== items[0].ExpressionAttributeValues[':config'].S,
            ...items.slice(1).map((u, i) => Number(rows.get(ids[i + 1])?.used?.N || 0) > Number(u.ExpressionAttributeValues[':room'].N))];
          if (failed.some(Boolean)) throw Object.assign(new Error('cond'), { name: 'TransactionCanceledException', CancellationReasons: failed.map(b => ({ Code: b ? 'ConditionalCheckFailed' : 'None' })) });
          if (!tokens.has(input.ClientRequestToken)) {
            items.slice(1).forEach((u, i) => rows.set(ids[i + 1], { used: { N: String(Number(rows.get(ids[i + 1])?.used?.N || 0) + Number(u.ExpressionAttributeValues[':units'].N)) } }));
            tokens.add(input.ClientRequestToken);
          }
          return {};
        }
      };
      const COORDS = {
        sofia: { city: 'Sofia', country: 'BG', lat: 42.6951, lng: 23.3248 },
        budapest: { city: 'Budapest', country: 'HU', lat: 47.4979, lng: 19.0402 },
        lisbon: { city: 'Lisbon', country: 'PT', lat: 38.7223, lng: -9.1393 },
        madrid: { city: 'Madrid', country: 'ES', lat: 40.4168, lng: -3.7038 },
        cancun: { city: 'Cancun', country: 'MX', lat: 21.1619, lng: -86.8515 },
        'fort lauderdale': { city: 'Fort Lauderdale', country: 'US', lat: 26.1224, lng: -80.1373 }
      };
      function routesFor(query) {
        if (String(query.origin).includes('LHR')) return async (from) => {
          if (from === 'LON' || from === 'LHR') return [{ origin: from, destination: 'LIS', departureDate: '2027-03-04', priceUsd: 110, price: 110, currency: 'USD', durationMinutes: 165, stops: 0 }];
          if (from === 'LIS') return [{ origin: 'LIS', destination: 'LON', departureDate: '2027-03-10', priceUsd: 115, price: 115, currency: 'USD', durationMinutes: 165, stops: 0 }];
          return [];
        };
        if (query.preferredDestination === 'SOF') return async (from) => {
          if (from === 'YTO' || from === 'YYZ') return [
            { origin: 'YTO', destination: 'SOF', departureDate: '2027-03-04', priceUsd: 380, price: 380, currency: 'USD', durationMinutes: 540, stops: 1 },
            { origin: 'YTO', destination: 'BUD', departureDate: '2027-03-04', priceUsd: 405, price: 405, currency: 'USD', durationMinutes: 540, stops: 1 }
          ];
          if (from === 'SOF') return [{ origin: 'SOF', destination: 'BUD', departureDate: '2027-03-09', priceUsd: 75, price: 75, currency: 'USD', durationMinutes: 85, stops: 0 }];
          if (from === 'BUD') return [
            { origin: 'BUD', destination: 'YTO', departureDate: '2027-03-14', priceUsd: 410, price: 410, currency: 'USD', durationMinutes: 570, stops: 1 },
            { origin: 'BUD', destination: 'YTO', departureDate: '2027-03-11', priceUsd: 410, price: 410, currency: 'USD', durationMinutes: 570, stops: 1 }
          ];
          return [];
        };
        return async (from) => {
          if (from === 'YTO' || from === 'YYZ') return [{ origin: 'YTO', destination: 'FLL', departureDate: '2027-03-04', priceUsd: 115, price: 115, currency: 'USD', durationMinutes: 190, stops: 0 }];
          if (from === 'FLL') return [{ origin: 'FLL', destination: 'YTO', departureDate: '2027-03-10', priceUsd: 120, price: 120, currency: 'USD', durationMinutes: 190, stops: 0 }];
          return [];
        };
      }
      generatedTour.getGeneratedTour = (query, options = {}) => origGetGeneratedTour(query, {
        ...options,
        quotaDynamo: mockQuotaDb,
        dynamo: mockQuotaDb,
        quotaClock: () => ${QUOTA_NOW},
        fareCache: false,
        fareMap: { ...(options.fareMap || {}), readRoutes: routesFor(query) },
        getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_cli_key' }),
        fetchFn: async (_u, init) => {
          const b = JSON.parse(init.body);
          const cur = b.market === 'GB' ? 'GBP' : 'CAD';
          const pax = Number(b.adults || 1) + Number(b.children || 0);
          const ov = b.origin === 'YYZ' && ['SOF', 'BUD'].includes(b.destination);
          const arr = ov ? new Date(Date.parse(b.departure_date) + 86400000).toISOString().slice(0, 10) : b.departure_date;
          const p = { observed_at: new Date().toISOString(), origin: b.origin, destination: b.destination, departure_date: b.departure_date, adults: b.adults || 1, children: b.children || 0,
            itineraries: [{ ignav_id: 'cli-' + b.origin + '-' + b.destination, price: { amount: 150 * pax, currency: cur, status: 'verified' }, adults: b.adults || 1, children: b.children || 0,
              outbound: { carrier: 'AC', duration_minutes: 210, segments: [{ marketing_carrier_code: 'AC', flight_number: '101', departure_airport: b.origin, arrival_airport: b.destination, departure_time_local: b.departure_date + 'T18:00:00', arrival_time_local: arr + 'T09:00:00', duration_minutes: 210 }] } }] };
          return { ok: true, status: 200, json: async () => p, text: async () => JSON.stringify(p) };
        },
        fetch: async (_u, init) => {
          const b = JSON.parse(init.body);
          const key = String(b.cityName || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').trim().toLowerCase();
          const m = COORDS[key] || COORDS.lisbon;
          const occ = b.occupancies[0];
          return { ok: true, status: 200, text: async () => JSON.stringify({
            hotels: [{ id: 'cli-' + m.country, name: 'Grand ' + m.city, city: m.city, country: m.country, latitude: m.lat, longitude: m.lng, starRating: 4, rating: 8.5 }],
            data: [{ hotelId: 'cli-' + m.country, roomTypes: [{ offerId: 'o1', offerRetailRate: { amount: 260, currency: b.currency }, rates: [{ name: 'Private Standard Room', adultCount: occ.adults, childCount: occ.children.length, childrenAges: occ.children, boardName: 'Room Only', retailRate: { total: [{ amount: 260, currency: b.currency }], taxesAndFees: [] }, cancellationPolicies: { refundableTag: 'RFN' } }] }] }]
          }) };
        }
      });
    `);

    const stdout = execFileSync(process.execPath, [
      '-r', preloadPath,
      cliPath, '--execute', '--approval', approvalPath, '--ledger', ledgerPath, '--out', outPath,
      '--schedule-stats', schedule.file, '--schedule-sha256', schedule.sha256
    ], {
      env: { ...QUOTA_ENV, PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    assert.ok(fs.existsSync(outPath));
    const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    assert.equal(parsed.executed, true);
    assert.equal(parsed.evaluation.ok, true, JSON.stringify(parsed.evaluation));
    assert.equal(parsed.evaluation.executedSearches, 10);
    assert.ok(parsed.evaluation.totalCombinedSends > 0 && parsed.evaluation.totalCombinedSends <= 200);
    assert.ok(stdout.includes('"executed": true'));
    assert.equal(parsed.schedule.routes, 5544);
    assert.ok(parsed.pairs.every(p => p.arms.v2.lane === 'public-v2' && p.arms.v2.publicV2.audience === p.audience));

    // 3. The default plan pins the retained aggregate: the fixture file is refused before any search (exit != 0)
    const defaultApprovalPath = path.join(tmpDir, 'default-approval.json');
    fs.writeFileSync(defaultApprovalPath, JSON.stringify(makeApprovalFor(acceptance.buildCampaignPlan())));
    let refusal = '';
    try {
      execFileSync(process.execPath, [cliPath, '--execute', '--approval', defaultApprovalPath, '--schedule-stats', schedule.file], {
        env: { ...QUOTA_ENV, PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT },
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) { refusal = String(err.stderr || ''); }
    assert.match(refusal, /Schedule aggregate is not the retained dataset/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('a critical acceptance failure stops the campaign at once and preserves accounting and partial results', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-v55-v2-stop-'));
  t_cleanup.push(tmpDir);
  const schedule = writeScheduleFixture(tmpDir);
  const plan = acceptance.buildCampaignPlan({ scheduleSha256: schedule.sha256 });
  const quotaDb = createTransactionalQuotaDynamo(QUOTA_ENV);
  const httpCounts = { ignav: 0, nuitee: 0 };
  const ledgerPath = path.join(tmpDir, 'ledger.json');
  const outPath = path.join(tmpDir, 'run.json');
  const searched = [];
  // Pair 2 (tor-5000-solo, V2 arm first) finds no inventory: a real empty result from the real serving path.
  const result = await acceptance.executeCampaign({
    plan, approval: makeApprovalFor(plan), env: QUOTA_ENV, ledgerPath, outPath, now: QUOTA_NOW,
    scheduleStatsPath: schedule.file, quotaDynamo: quotaDb, quotaClock: () => QUOTA_NOW,
    fareMapOptions: (pair, arm, armEnv) => {
      searched.push(`${pair.pairId}:${arm}`);
      return { env: armEnv, readRoutes: pair.pairId === 'tor-5000-solo' ? async () => [] : makeOfflineRoutesForPair(pair) };
    },
    fetchFn: makeMockIgnavFetch(httpCounts),
    fetch: makeMockNuiteeFetch(httpCounts),
    getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_test_key' }),
    fareCache: false
  });

  // Stopped immediately: the failing arm is the last search; no later arm or pair was started.
  assert.deepEqual(searched, ['tor-1500-solo:v55', 'tor-1500-solo:v2', 'tor-5000-solo:v2']);
  assert.deepEqual(result.executionOrder.map(x => `${x.pairId}:${x.arm}`), searched);
  assert.equal(result.completed, false);
  assert.equal(result.stoppedEarly.pairId, 'tor-5000-solo');
  assert.equal(result.stoppedEarly.arm, 'v2');
  assert.ok(result.stoppedEarly.issues.includes('empty-recommendations'), JSON.stringify(result.stoppedEarly));
  assert.equal(result.evaluation.ok, false);
  assert.ok(result.evaluation.issues.includes('campaign-stopped:tor-5000-solo:v2'));

  // Partial results: the completed pair is intact and still passes; the failed arm is recorded.
  assert.equal(result.pairs.length, 2);
  assert.equal(result.evaluation.pairResults[0].ok, true, JSON.stringify(result.evaluation.pairResults[0]));
  assert.equal(result.pairs[1].arms.v2.executed, true);
  assert.equal(result.pairs[1].arms.v55, undefined);

  // Accounting: every provider HTTP send is in the persistent quota, the file ledger and the run output.
  const sent = httpCounts.ignav + httpCounts.nuitee;
  assert.ok(sent > 0);
  assert.equal(quotaDb.usedFor('IGNAV#', 'daily#') + quotaDb.usedFor('NUITEE#', 'daily#'), sent);
  assert.equal(result.evaluation.totalCombinedSends, sent);
  assert.equal(JSON.parse(fs.readFileSync(ledgerPath, 'utf8')).used.total, sent);
  const written = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  assert.deepEqual(written.stoppedEarly, result.stoppedEarly);
  assert.equal(written.budgetSummary.used.total, sent);
  assert.deepEqual(written.executionOrder, result.executionOrder);
});

test('a runner error mid-search stops the campaign and still writes the partial run', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-v55-v2-crash-'));
  t_cleanup.push(tmpDir);
  const schedule = writeScheduleFixture(tmpDir);
  const plan = acceptance.buildCampaignPlan({ scheduleSha256: schedule.sha256 });
  const outPath = path.join(tmpDir, 'run.json');
  let calls = 0;
  let searches = 0;
  const result = await acceptance.executeCampaign({
    plan, approval: makeApprovalFor(plan), env: QUOTA_ENV, outPath, now: QUOTA_NOW, scheduleStatsPath: schedule.file,
    // The runner itself fails while preparing the first search (outside the provider call).
    fareMapOptions: () => { calls++; throw new Error('fare map unavailable'); },
    getGeneratedTourImpl: async () => { searches++; return {}; }
  });
  assert.equal(calls, 1, 'nothing runs after the error');
  assert.equal(searches, 0);
  assert.equal(result.completed, false);
  assert.equal(result.executionOrder.length, 0);
  assert.deepEqual(result.stoppedEarly.issues, ['runner-error:fare map unavailable']);
  const written = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  assert.deepEqual(written.stoppedEarly, result.stoppedEarly);
  assert.equal(written.budgetSummary.used.total, 0);
  assert.equal(written.evaluation.ok, false);
});

test('the runtime reads the schedule aggregate from SCHEDULE_STATS_PATH only; the runner refuses anything but the pinned dataset before sending', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-v55-v2-sched-'));
  t_cleanup.push(tmpDir);
  const schedule = writeScheduleFixture(tmpDir);
  const now = Date.parse('2026-12-10T12:00:00Z');
  // The setting the previous runner used is not read by the runtime at all.
  assert.equal(scheduleIntelligence.loadScheduleIndex({ SCHEDULE_INTELLIGENCE_STATS_PATH: schedule.file }, { now }), null);
  assert.equal(scheduleIntelligence.loadScheduleIndex({ SCHEDULE_STATS_PATH: schedule.file }, { now }).routes.size, 5544);
  // Gateway evidence (what the public V2 ranking receives) follows the same setting.
  const evidence = env => gateway.receiveRecommendationEvidence({ env: { GATEWAY_DISCOVERY_V56: 'on', ...env }, now, includeSchedule: true });
  assert.equal(evidence({ SCHEDULE_INTELLIGENCE_STATS_PATH: schedule.file }).scheduleIndex, null);
  assert.equal(evidence({ SCHEDULE_STATS_PATH: schedule.file }).scheduleIndex.routes.size, 5544);

  const pin = { routes: 5544, sha256: schedule.sha256 };
  assert.equal(acceptance.verifyScheduleDataset(schedule.file, pin, now).routes, 5544);
  assert.throws(() => acceptance.verifyScheduleDataset(null, pin, now), /--schedule-stats is required/);
  assert.throws(() => acceptance.verifyScheduleDataset(schedule.file, acceptance.RETAINED_SCHEDULE, now), /not the retained dataset/);
  // Right bytes but the wrong size (or an expired/invalid file) is refused too.
  assert.throws(() => acceptance.verifyScheduleDataset(schedule.file, { ...pin, routes: 5543 }, now), /5543 routes/);
  const short = JSON.parse(fs.readFileSync(schedule.file, 'utf8'));
  short.routes = short.routes.slice(0, 100);
  const shortFile = path.join(tmpDir, 'short.json');
  fs.writeFileSync(shortFile, JSON.stringify(short));
  const shortPin = { routes: 5544, sha256: crypto.createHash('sha256').update(fs.readFileSync(shortFile)).digest('hex') };
  assert.throws(() => acceptance.verifyScheduleDataset(shortFile, shortPin, now), /got 100/);

  // executeCampaign refuses before any search when the path is missing.
  const plan = acceptance.buildCampaignPlan({ scheduleSha256: schedule.sha256 });
  let searched = 0;
  await assert.rejects(() => acceptance.executeCampaign({ plan, approval: makeApprovalFor(plan), env: QUOTA_ENV, now: QUOTA_NOW,
    getGeneratedTourImpl: async () => { searched++; return {}; } }), /--schedule-stats is required/);
  assert.equal(searched, 0);
});

test('gateway-connectivity parseSeasonRange accepts both ASCII hyphen and Unicode en-dash', () => {
  const adapter = gateway.createDestinationCatalogueAdapter([
    { cityId: 'test-ascii', cityName: 'Alpha', country: 'Testland', countryCode: 'TL', airportCode: 'ALP', latitude: 0, longitude: 0, bestSeason: 'May-Sep' },
    { cityId: 'test-endash', cityName: 'Beta', country: 'Testland', countryCode: 'TL', airportCode: 'BET', latitude: 1, longitude: 1, bestSeason: 'May\u2013Sep' }
  ], { env: { CATALOGUE_OVERLAY_C2_V56: 'off' } });
  const a = adapter.seasonSuitability('test-ascii', '2027-07');
  const b = adapter.seasonSuitability('test-endash', '2027-07');
  assert.deepEqual(b, a);
});
