'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makePlan } = require('../../ops/global-expansion/schedule-plan.cjs');
const { collectCampaign, deriveCampaign, validateApproval } = require('../../ops/global-expansion/collect.cjs');
const { run: validation } = require('../../ops/global-expansion/provider-validation.cjs');
const { loadExpansion, connectVisitorBase, migrateRegistry } = require('../../backend/services/domain/schedules/registry-expansion');
const { createDestinationCatalogueAdapter, classifyGroup1Gateways, receiveRecommendationEvidence, gatewayDiscoveryShadow, recommendationIntelligence } = require('../../backend/services/domain/schedules/gateway-connectivity-interface');
const { screenLeg, indexStats } = require('../../backend/services/domain/schedules/schedule-intelligence');
const { apiMarketAdapter } = require('../../backend/services/providers/schedules/aerodatabox/aerodatabox-fids');
const { createFareBook } = require('../../backend/services/domain/planner-v2/fare-book');
const discovery = require('../../backend/services/domain/discovery/serpapi-discovery');
const { normalizeExplore } = require('../../backend/services/providers/flights/serpapi/serpapi-explore');

const now = Date.parse('2026-12-09T17:00:00Z');
const start = '2027-01';
const routeDate = '2026-12-08';
const fixture = units => makePlan({ start, units, routeDate });
test('monthly scenarios count physical airports, both FIDS directions, trailing route stats and retries', () => {
  const [starter, pro, direct] = [5000, 15000, 40000].map(fixture);
  assert.equal(starter.summary.airportsOnManifest, 657);
  assert.deepEqual([starter, pro, direct].map(p => p.summary.sampledAirports), [84, 349, 655]);
  for (const { summary, pilotWindows, fullWindows, routeJobs } of [starter, pro, direct]) {
    assert.equal(Object.keys(summary.byRegion).length, 6);
    assert.equal(pilotWindows.length, 84);
    assert.equal(new Set([...pilotWindows, ...fullWindows].map(w => w.key)).size, summary.fidsRequests);
    assert.equal(summary.fidsRequests * 2 + routeJobs.length * 6, summary.expectedUnits);
    assert.equal(summary.expectedUnits + summary.retrySlots * 2, summary.maxUnits);
    assert.equal(summary.expectedRequests + summary.retrySlots, summary.maxRequests);
  }
  assert.ok(['HND', 'ICN', 'JFK', 'LAX', 'NBO', 'AKL', 'SCL', 'AMS'].every(code => starter.fullWindows.some(w => w.airport === code)));
  const reused = makePlan({ start, routeDate, reuseAirportMonths: ['YYZ|2027-01', 'YYZ|2027-03'] });
  assert.equal(reused.summary.reusedAirportWeeks, 1);
  assert.equal(reused.summary.expectedUnits, starter.summary.expectedUnits - 28);
});

function approval(plan, overrides = {}) {
  return {
    schema: 'gv-schedule-approval-v1', mode: 'pilot-and-full', approvedBy: 'offline owner fixture', planHash: plan.hash,
    account: {
      channel: 'rapidapi', planUnits: 5000, monthlyUsd: 8, windowHours: 12,
      checkedAt: new Date(now).toISOString(), cycleEndsAt: '2026-12-31T00:00:00Z',
      entitlementReference: 'synthetic-account', minLocalDate: '2026-12-01', maxLocalDate: '2027-05-31',
      remainingUnits: 5000, remainingHttp: 2700, fidsUnits: 2, feedUnits: 0, routeStatsUnits: 6,
      routeStatsAvailable: true, overageDisabled: true, minIntervalMs: 1000, ...overrides
    },
    rights: { internalRaw: true, internalDerived: true, rawDays: 7 }
  };
}

test('paid execution fails before I/O on bad account horizon, unsigned scope and comparison price', async () => {
  const plan = fixture(5000);
  assert.throws(() => validateApproval(plan, approval(plan), now), /date coverage/);
  const fiveMonths = makePlan({ start, count: 5 });
  const partialAllowance = approval(fiveMonths, { remainingUnits: 4200 });
  const caps = { maxRequests: fiveMonths.summary.expectedRequests + 50, maxUnits: 4000 };
  assert.equal(validateApproval(fiveMonths, { ...partialAllowance, caps }, now).units, 4000);
  assert.equal(validateApproval(fiveMonths, partialAllowance, now).units, 4000);
  assert.throws(() => validateApproval(fiveMonths, { ...partialAllowance, caps: { ...caps, maxUnits: 1 } }, now), /budget/);
  const direct = fixture(40000);
  assert.throws(() => validateApproval(direct, approval(direct, { planUnits: 40000, monthlyUsd: 19 }), now), /budget/);
  let sent = 0;
  await assert.rejects(collectCampaign(plan, null, { env: { SCHEDULE_COLLECT: 'on' }, now: () => now, fetch: async () => sent++ }), /Approval/);
  assert.equal(sent, 0);
});

function campaignFixture(t, { routeStats = false, routeResponse = () => ({ status: 200, json: async () => ({ routes: [] }) }) } = {}) {
  const plan = makePlan({ start, count: 1, ...(routeStats ? { routeDate } : {}) });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-expansion-test-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const all = [...plan.pilotWindows, ...plan.fullWindows];
  const airports = require('../../ops/global-expansion/airports-657.json');
  const sa = new Map(airports.map(row => [row.iata, row]));
  const calls = [];
  let at = now;
  const fetch = async (request, options) => {
    calls.push(new URL(request).pathname);
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['X-RapidAPI-Key'], 'offline');
    const url = new URL(request);
    if (url.pathname.endsWith('FlightSchedules')) {
      return { status: 200, json: async () => ({ service: 'FlightSchedules', status: 'OK' }) };
    }
    if (url.pathname.endsWith('airports')) {
      return { status: 200, json: async () => ({ items: ['CAD4', 'Z13', 'CKX', ...airports.map(row => row.icao)] }) };
    }
    if (url.pathname.includes('/stats/routes/')) return routeResponse(url.pathname);
    const [from, startLocal] = url.pathname.split('/').slice(4, 6);
    const w = all.find(row => row.airport === from && row.fromLocal === startLocal);
    assert.ok(w);
    const dep = Date.parse(w.windowStartUtc) + 300000;
    const to = from === 'YYZ' ? 'LIS' : 'YYZ';
    const body = { departures: [
      { number: 'AA 8', codeshareStatus: 'IsOperator', departure: { scheduledTime: { utc: new Date(dep).toISOString() } },
        arrival: { airport: { iata: to, timeZone: sa.get(to).timeZone }, scheduledTime: { utc: new Date(dep + 25200000).toISOString() } },
        airline: { iata: 'AA' } },
      { number: 'BA 8', codeshareStatus: 'IsCodeshared', departure: { scheduledTime: { utc: new Date(dep).toISOString() } },
        arrival: { airport: { iata: to }, scheduledTime: { utc: new Date(dep + 25200000).toISOString() } }, airline: { iata: 'BA' } }
    ] };
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  const deps = { env: { SCHEDULE_COLLECT: 'on', ADB_API_KEY: 'offline' }, fetch, now: () => at, root, limiter: async () => {} };
  return { plan, root, calls, deps, setTime: value => { at = value; } };
}

test('approved six-continent pilot validates, continues and resumes against exact durable counts', async t => {
  const { plan, root, calls, deps } = campaignFixture(t);
  const approved = approval(plan);
  const pilotOnly = await collectCampaign(plan, { ...approved, mode: 'pilot' }, deps);
  assert.equal(pilotOnly.decision, 'pilot-validated');
  assert.ok(pilotOnly.pilotValidation.capturedBytes > 0);
  assert.deepEqual(pilotOnly.totals, { requests: 86, units: 168, usd: 0, unitsUnknown: 0 });
  const result = await collectCampaign(plan, approved, deps);
  assert.equal(result.decision, 'collection-ended');
  assert.equal(calls.length, plan.summary.expectedRequests);
  assert.equal(result.totals.units, plan.summary.expectedUnits);
  assert.equal(result.coverage.complete, 24 * 7);
  await collectCampaign(plan, approved, deps);
  assert.equal(calls.length, plan.summary.expectedRequests);
  const stage1 = deriveCampaign(plan, { root, now });
  const dataset = deriveCampaign(plan, { root, now, stage1 });
  const yyz = dataset.routes.find(route => route.from === 'YYZ' && route.to === 'LIS');
  assert.equal(yyz.months[0].operations, 14, 'codeshares and Stage 1 overlap count once');
  assert.equal(yyz.monthStats['2027-01'].operatorsCount, 1);
  const index = indexStats(dataset);
  assert.equal(screenLeg({ from: 'YYZ', to: 'LIS', date: '2027-02-08' }, index, { now }).status, 'unknown');
  const gateways = classifyGroup1Gateways({ originCode: 'YYZ', travelMonth: '2027-01', returnMonth: '2027-02', scheduleIndex: index, now });
  assert.equal(gateways.gateways[0].returnEvidence, 'unknown');
  assert.equal(gateways.gateways[0].impliesLowPrice, false);
});

test('partial collection resumes using refreshed remaining budget, with original ceilings and expiry bound to the campaign', async t => {
  const { plan, calls, deps, setTime } = campaignFixture(t);
  const expiry = new Date(now + 15 * 3600000).toISOString();
  const base = { ...approval(plan), expiresAt: expiry, caps: { maxRequests: 380, maxUnits: 750 } };
  const normalFetch = deps.fetch;
  deps.fetch = async (...args) => {
    if (calls.length === 92) deps.env.SCHEDULE_COLLECT_KILL = 'on';
    return normalFetch(...args);
  };
  const partial = await collectCampaign(plan, base, deps);
  assert.equal(partial.decision, 'collection-held');
  assert.equal(partial.totals.requests, 93);
  const seen = calls.slice();
  deps.env.SCHEDULE_COLLECT_KILL = 'off';
  const later = now + 3600000;
  setTime(later);
  const balance = {
    checkedAt: new Date(later).toISOString(),
    remainingHttp: plan.summary.expectedRequests - 93,
    remainingUnits: plan.summary.expectedUnits - partial.totals.units
  };
  const refresh = { ...base, account: { ...base.account, ...balance } };
  await assert.rejects(collectCampaign(plan, { ...refresh, account: { ...refresh.account, remainingUnits: balance.remainingUnits - 1 } }, deps), /outstanding/);
  await assert.rejects(collectCampaign(plan, { ...refresh, account: { ...refresh.account, remainingHttp: balance.remainingHttp - 1 } }, deps), /outstanding/);
  await assert.rejects(collectCampaign(plan, { ...refresh, caps: { ...base.caps, maxUnits: 760 } }, deps), /cannot be increased/);
  await assert.rejects(collectCampaign(plan, { ...refresh, account: { ...refresh.account, entitlementReference: 'different' } }, deps), /different account or cycle/);
  await assert.rejects(collectCampaign(plan, { ...refresh, account: { ...refresh.account, cycleEndsAt: '2027-01-04T00:00:00Z' } }, deps), /different account or cycle/);
  await assert.rejects(collectCampaign(plan, { ...refresh, expiresAt: new Date(later).toISOString() }, deps), /Approval/);
  assert.equal(calls.length, 93);
  const completed = await collectCampaign(plan, refresh, deps);
  assert.equal(completed.decision, 'collection-ended');
  assert.equal(completed.totals.requests, plan.summary.expectedRequests);
  assert.equal(completed.totals.units, plan.summary.expectedUnits);
  assert.ok(calls.slice(93).every(url => !seen.includes(url)));
  const repeated = await collectCampaign(plan, refresh, deps);
  assert.deepEqual(repeated.totals, completed.totals);
});

test('HTTP 502 from an optional historical route is a paid terminal gap and does not block resume', async t => {
  let count = 0;
  const fixture = campaignFixture(t, { routeStats: true, routeResponse: () => {
    if (++count === 1) {
      fixture.deps.env.SCHEDULE_COLLECT_KILL = 'on';
      return { status: 502 };
    }
    return { status: 200, json: async () => ({ routes: [] }) };
  } });
  const { plan, calls, deps, setTime } = fixture;
  const approved = approval(plan);
  const first = await collectCampaign(plan, approved, deps);
  assert.equal(first.decision, 'collection-held');
  assert.equal(first.routeStop, 'kill-switch');
  assert.equal(first.routeCoverage.missing.find(row => row.reason === 'http-502').icao, plan.routeJobs[0].icao);
  const failed = calls.at(-1);
  deps.env.SCHEDULE_COLLECT_KILL = 'off';
  setTime(now + 60_000);
  const remaining = { ...approved, account: { ...approved.account, checkedAt: new Date(now + 60_000).toISOString(),
    remainingHttp: plan.routeJobs.length - 1, remainingUnits: (plan.routeJobs.length - 1) * 6 } };
  const final = await collectCampaign(plan, remaining, deps);
  assert.equal(final.decision, 'collection-ended-with-gaps');
  assert.equal(final.routeCoverage.complete, plan.routeJobs.length - 1);
  assert.deepEqual(final.routeCoverage.missing, [{ ...plan.routeJobs[0], reason: 'http-502' }]);
  assert.equal(final.totals.requests, plan.summary.expectedRequests);
  assert.equal(final.totals.units, plan.summary.expectedUnits);
  assert.equal(calls.filter(url => url === failed).length, 1);
});

test('an interrupted optional send keeps its charged reservation and blocks further network activity', async t => {
  const { plan, calls, deps, root } = campaignFixture(t, { routeStats: true, routeResponse: () => {
    throw new Error('response lost');
  } });
  const approved = approval(plan);
  await assert.rejects(collectCampaign(plan, approved, deps), /Unsettled request/);
  const file = path.join(root, plan.hash, 'ledger.json');
  const bytes = fs.readFileSync(file, 'utf8');
  const state = JSON.parse(bytes);
  assert.equal(state.windows['route|' + plan.routeJobs[0].icao + '|' + routeDate].status, 'reserved');
  assert.equal(state.months['2026-12'].units, plan.summary.fidsRequests * 2 + 6);
  const sent = calls.length;
  await assert.rejects(collectCampaign(plan, approved, deps), /unsettled reservation/);
  assert.equal(calls.length, sent);
  assert.equal(fs.readFileSync(file, 'utf8'), bytes);
});

test('API.Market uses an exact ICAO URL, a separate credential header and 24h windows', () => {
  const adapter = apiMarketAdapter(new Map([['YYZ', 'CYYZ']]));
  assert.deepEqual(adapter.headers('abc'), { 'x-api-market-key': 'abc' });
  assert.match(adapter.fidsUrl({ airport: 'YYZ', fromLocal: '2027-01-01T00:00', toLocal: '2027-01-01T23:59' }), /^https:\/\/prod\.api\.market\/api\/v1\/aedbx\/aerodatabox\/flights\/airports\/icao\/CYYZ/);
  const fullDay = makePlan({ start, count: 1, windowHours: 24 });
  assert.equal(fullDay.pilotWindows.length, 42);
  assert.equal(fullDay.summary.pilotFidsUnits, 84);
});

test('the canonical registry, shared airports and quarantines are preserved in the additive adapter', () => {
  const bundle = loadExpansion();
  assert.equal(bundle.base.records.length, 1000);
  assert.equal(new Set(bundle.combined.map(row => row.cityId)).size, 1085);
  assert.equal(bundle.additions.filter(row => !row.requiresGatewayTransfer).length, 46);
  assert.equal(bundle.adjudications.filter(row => row.category === 'flight-market' && row.decision === 'unresolved').length, 14);
  assert.equal(bundle.withheldLodgingCityIds.length, 40);
  const rawBase = fs.readFileSync(require.resolve('../../backend/data/unified-city-registry-1000-668b.json'));
  const malformed = structuredClone(require('../../backend/data/gv-registry-expansion-02.json'));
  malformed.entries[0].providerKeys = { fake: 'fake' };
  assert.throws(() => migrateRegistry(rawBase, malformed), /non-dormant/);
  const env = { REGISTRY_EXPANSION_PREVIEW_V56: 'on' };
  const legacy = createDestinationCatalogueAdapter(bundle.base, { env });
  const preview = createDestinationCatalogueAdapter(bundle.base, { env, allowExpansionPreview: true });
  assert.equal(preview.size, legacy.size);
  assert.equal(legacy.listExpansionCandidates().length, 0);
  assert.equal(preview.listExpansionCandidates().length, 85);
  assert.equal(preview.getByCityId('gvdi-uz-khiva'), null);
  assert.deepEqual(preview.getAllByAirport('UGC'), legacy.getAllByAirport('UGC'));
});

test('serving and shadow share canonical intake, reject invalid schedules and isolate the dormant preview', () => {
  const env = { GATEWAY_DISCOVERY_V56: 'on', CATALOGUE_OVERLAY_C2_V56: 'on', REGISTRY_EXPANSION_PREVIEW_V56: 'on' };
  const opts = { env, now, scheduleDataset: { schema: 'raw' }, includeSchedule: true };
  const received = receiveRecommendationEvidence(opts);
  assert.equal(received.catalogueAdapter.size, 1000);
  assert.equal(received.catalogueAdapter.c2OverlayStatus.applied, true);
  assert.equal(received.catalogueAdapter.listExpansionCandidates().length, 0);
  assert.equal(received.scheduleIndex, null);
  const advisory = recommendationIntelligence({ ...opts, originCode: 'YYZ', evidence: received });
  assert.equal(advisory.score({ legs: [{ from: 'YYZ', to: 'LIS', date: '2027-01-10' }] }, new Map()), 0);
  const shadow = gatewayDiscoveryShadow({ ...opts, env: { ...env, GATEWAY_DISCOVERY_V56: 'shadow' },
    originCode: 'YYZ', travelMonth: '2027-01', interests: [] });
  assert.equal(shadow.c2Applied, true);
  assert.equal(shadow.evidenceStatus, 'unknown');
  const preview = receiveRecommendationEvidence({ ...opts, allowExpansionPreview: true });
  assert.equal(preview.catalogueAdapter.listExpansionCandidates().length, 85);
  assert.equal(preview.catalogueAdapter.getByCityId('gvdi-uz-khiva'), null);
});

test('SerpApi serving admission requires the explicitly selected private Explore pilot', () => {
  const env = { SERPAPI_DISCOVERY: 'on', SERPAPI_EXPLORE: 'on', SERPAPI_EXPLORE_PILOT: 'on' };
  const team = { plannerV2Mode: 'on', plannerV2Team: 'verified-team' };
  assert.equal(discovery.teamPilotEnabled(env, team), true);
  assert.equal(discovery.teamPilotEnabled(env, { ...team, publicV2: { audience: 'guest' } }), false);
  assert.equal(discovery.teamPilotEnabled(env, { ...team, publicV2: { audience: 'member' } }), false);
  assert.equal(discovery.teamPilotEnabled(env, { ...team, plannerV2Mode: 'shadow' }), false);
  assert.equal(discovery.teamPilotEnabled(env, { plannerV2Mode: 'on' }), false);
  assert.equal(discovery.teamPilotEnabled({ ...env, SERPAPI_EXPLORE_PILOT: 'off' }, team), false);
});

test('visitor-base quote requires the actual property and two independently priced dated transfers', () => {
  const city = loadExpansion().byCityId.get('gvdi-uz-khiva');
  const stay = { cityId: city.cityId, propertyId: 'fixture', availabilityVerified: true,
    checkinDeadlineUtc: '2027-01-10T23:30:00Z', checkoutReadyUtc: '2027-01-13T09:00:00Z' };
  const itinerary = { stay, arrivalAirport: 'UGC', returnAirport: 'UGC', partyKey: '2A', currency: 'USD',
    arrivalUtc: '2027-01-10T13:00:00Z', returnDepartureUtc: '2027-01-13T18:00:00Z' };
  const common = { cityId: city.cityId, airport: 'UGC', partyKey: '2A', currency: 'USD', operator: 'fixture', status: 'quoted',
    totalMinor: 2500, includesMandatoryFees: true, evidenceRef: 'fixture', modes: ['road'],
    observedAt: '2026-12-09T16:00:00Z', expiresAt: '2026-12-10T16:00:00Z' };
  const inbound = { ...common, direction: 'to-visitor-base', departureUtc: '2027-01-10T15:00:00Z', arrivalUtc: '2027-01-10T16:00:00Z' };
  const outbound = { ...common, direction: 'to-airport', departureUtc: '2027-01-13T11:00:00Z', arrivalUtc: '2027-01-13T12:00:00Z' };
  assert.equal(connectVisitorBase(city, itinerary, [inbound], { now }), null);
  assert.equal(connectVisitorBase(city, itinerary, [inbound, { ...outbound, currency: 'CAD' }], { now }), null);
  assert.equal(connectVisitorBase(city, itinerary, [inbound, { ...outbound, arrivalUtc: '2027-01-13T17:00:00Z' }], { now }), null);
  assert.equal(connectVisitorBase(city, itinerary, [inbound, outbound], { now }).itineraryTransferCostMinor, 5000);
});

test('SerpApi dedup uses both dates, admits eligible physical airports and yields to exact cached fares', async () => {
  const row = { destination_airport: { code: 'HND' }, flight_price: 300, start_date: '2027-01-09', end_date: '2027-01-16' };
  const destinations = [row, { ...row, end_date: '2027-01-17' }, { ...row, flight_price: 220 }, { ...row, destination_airport: { code: 'NRT' } }];
  assert.equal(normalizeExplore({ destinations }, { origin: 'SYD', env: {} }).rows.length, 3);
  const result = await discovery.collect({ origin: 'SYD', budgetUsd: 3000, nights: 7 }, {
    env: { SERPAPI_EXPLORE: 'on', SERPAPI_EXPLORE_ORIGINS: 'SYD', SERPAPI_EXPLORE_REGIONS: 'asia' },
    client: { search: async () => ({ ok: true, body: { destinations } }) },
    departureDates: ['2027-01-09'], minDays: 7, maxDays: 7, eligibleAirport: code => code === 'HND'
  });
  assert.deepEqual(result.candidates.map(c => [c.priceUsd, c.verified]), [[220, false]]);
  const book = createFareBook({ nowMs: now, home: 'SYD' });
  book.addRows([{ origin: 'SYD', destination: 'HND', departureDate: '2027-01-09', priceUsd: 480 }]);
  for (const rows of result.rows.values()) book.addRows(rows);
  assert.equal(book.lookup('SYD', 'HND', '2027-01-09').priceUsd, 480);
  assert.equal(book.lookup('HND', 'SYD', '2027-01-16').estimateOnly, true);
});

test('owner batch is deduplicated, gated and budgeted without inferring offers', () => {
  const batch = validation(['--origin', 'YYZ', '--departure', '2099-03-04']);
  assert.equal(batch.approved, false);
  assert.equal(batch.validation.requests, 184);
  assert.equal(new Set(batch.validation.tasks.map(task => task.id)).size, 184);
  assert.equal(batch.validation.transferEvidenceRequired, 39);
  assert.equal(batch.validation.actualNuiteeSpendUsd, null);
  assert.equal(batch.explorePilot.tasks.length, 9);
});
