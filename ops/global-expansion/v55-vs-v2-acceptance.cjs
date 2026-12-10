'use strict';

// Matched V55 (control) vs V2 (treatment) live acceptance campaign manifest,
// fail-closed execution gate, metered serving runner, and strict invariant evaluator.
//
// Default mode (--dry-run) makes ZERO network or AWS calls.
// Live execution (--execute --approval <file>) is strictly refused without:
//   1. an explicit owner-signed approval JSON matching the planHash within the
//      12-search / 240-send ceiling, AND
//   2. valid persistent DynamoDB quota configuration for both Ignav and Nuitee.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseArgs } = require('node:util');

const { createExperimentBudget } = require('../../backend/services/domain/live-fares/experiment-budget');
const ignavQuota = require('../../backend/services/providers/flights/ignav/ignav-quota');
const nuiteeQuota = require('../../backend/services/providers/stays/nuitee/nuitee-quota');
const publicServing = require('../../backend/services/domain/planner-v2/public-serving');
const bookingEvidence = require('../../backend/services/domain/pricing/booking-evidence');
const scheduleIntelligence = require('../../backend/services/domain/schedules/schedule-intelligence');

// v2: the V2 arm runs the public V2 serving lane (publicServing.serveAdmitted, as the Function URL route does after
// admission) with guest and member audiences; the schedule aggregate is loaded through SCHEDULE_STATS_PATH and
// pinned; the campaign stops at the first failed acceptance gate.
const CAMPAIGN_SCHEMA = 'gv-v55-vs-v2-acceptance-campaign-v2';
const APPROVAL_SCHEMA = 'gv-v55-vs-v2-acceptance-approval-v1';
const RUN_SCHEMA = 'gv-v55-vs-v2-acceptance-run-v2';
// The retained 5,544-route aggregate as packaged for release (data/globevoy-derived-schedules-v2.json,
// launch manifest scheduleStats.sha256 of the 307de12 candidate).
const RETAINED_SCHEDULE = Object.freeze({
  routes: 5544,
  sha256: '3eaa09a74cea03fef8cf7ac583396c3af661245895aa49d331560571a93dae88'
});
const PROMOTED_DESTINATIONS = 21;
// The production site origin the Function URL sees from browsers (route-diversity-687b production marker).
const PRODUCTION_REQUEST_ORIGIN = 'https://globevoy.com';
const ARM_LANES = Object.freeze({ v55: 'team-v55', v2: 'public-v2' });
const MAX_SEARCHES = 12;
const MAX_SENDS_PER_SEARCH = 20;
const MAX_COMBINED_SENDS = 240;
const MAX_CANDIDATE_CHECKS = 8;
const IGNAV_UNIT_USD = 0.002;
const MAX_IGNAV_WORST_CASE_USD = 0.48;
const VALID_PORTFOLIO_ROLES = new Set([
  'maximum-savings',
  'balanced-experience',
  'comfort-upgrade',
  'maximum-adventure'
]);

const DEFAULT_LAMBDA_SETTINGS_PATH = path.resolve(__dirname, '../../backend/config/lambda-settings.json');

const DEFAULT_PAIRS = Object.freeze([
  {
    pairId: 'tor-1500-solo',
    label: 'Toronto solo C$1,500',
    armOrder: ['v55', 'v2'],
    ready: true,
    // Public V2 audience for the V2 arm; the V55 control shows the same number of cards.
    audience: 'guest',
    query: {
      origin: 'YYZ',
      currency: 'CAD',
      budget: 1500,
      adults: 1,
      children: 0,
      rooms: 1,
      departureDate: '2027-03-04',
      returnDate: '2027-03-11',
      month: '2027-03',
      flexible: true,
      pool: '1',
      poolShow: '1'
    }
  },
  {
    pairId: 'tor-5000-solo',
    label: 'Toronto solo C$5,000',
    armOrder: ['v2', 'v55'],
    ready: true,
    // Public V2 audience for the V2 arm; the V55 control shows the same number of cards.
    audience: 'member',
    query: {
      origin: 'YYZ',
      currency: 'CAD',
      budget: 5000,
      adults: 1,
      children: 0,
      rooms: 1,
      departureDate: '2027-03-04',
      returnDate: '2027-03-18',
      month: '2027-03',
      flexible: true,
      pool: '1',
      poolShow: '3'
    }
  },
  {
    pairId: 'tor-2500-family',
    label: 'Toronto family C$2,500',
    armOrder: ['v55', 'v2'],
    ready: true,
    // Public V2 audience for the V2 arm; the V55 control shows the same number of cards.
    audience: 'member',
    query: {
      origin: 'YYZ',
      currency: 'CAD',
      budget: 2500,
      adults: 2,
      children: 1,
      childrenAges: [8],
      rooms: 1,
      departureDate: '2027-03-04',
      returnDate: '2027-03-11',
      month: '2027-03',
      flexible: true,
      pool: '1',
      poolShow: '3'
    }
  },
  {
    pairId: 'lon-4000-couple',
    label: 'London couple £4,000',
    armOrder: ['v2', 'v55'],
    ready: true,
    // Public V2 audience for the V2 arm; the V55 control shows the same number of cards.
    audience: 'guest',
    query: {
      origin: 'LHR',
      currency: 'GBP',
      budget: 4000,
      adults: 2,
      children: 0,
      rooms: 1,
      departureDate: '2027-03-04',
      returnDate: '2027-03-14',
      month: '2027-03',
      flexible: true,
      pool: '1',
      poolShow: '1'
    }
  },
  {
    pairId: 'validated-air-market',
    label: 'Validated new air market (Sofia, BG — YYZ->SOF)',
    armOrder: ['v55', 'v2'],
    ready: true,
    // Public V2 audience for the V2 arm; the V55 control shows the same number of cards.
    audience: 'member',
    validatedExpansionCityId: 'gvdi-bg-sofia',
    query: {
      origin: 'YYZ',
      currency: 'CAD',
      budget: 3200,
      adults: 1,
      children: 0,
      rooms: 1,
      departureDate: '2027-03-04',
      returnDate: '2027-03-14',
      month: '2027-03',
      flexible: true,
      preferredDestination: 'SOF',
      pool: '1',
      poolShow: '3'
    }
  },
  {
    pairId: 'validated-surface-transfer-market',
    label: 'Validated surface-transfer market (deferred pending contracted supplier quotes)',
    armOrder: ['v2', 'v55'],
    ready: false,
    deferralReason: 'no-contracted-live-two-way-surface-transfer-quotes-yet',
    query: null
  }
]);

const ARM_CONFIGS = Object.freeze({
  v55: Object.freeze({
    label: 'V55 stable team control',
    lane: ARM_LANES.v55,
    env: Object.freeze({
      PLANNER_V2: 'on',
      PLANNER_V2_QUALITY_V55: 'on',
      FARE_MAP_BUDGET_HARDENING: 'on',
      FARE_MAP_VERIFICATION_BUDGET: '20',
      PUBLIC_V2_SERVING: 'off',
      EXPERIENCE_PORTFOLIO_V56: 'off',
      EXPERIENCE_PORTFOLIO_FLEX_V56: 'off',
      CATALOGUE_OVERLAY_C2_V56: 'off',
      GATEWAY_DISCOVERY_V56: 'off',
      REGISTRY_EXPANSION_PROMOTED_V56: 'off',
      SCHEDULE_PRESCREEN: 'off',
      SERPAPI_DISCOVERY: 'off',
      SERPAPI_EXPLORE: 'off'
    })
  }),
  v2: Object.freeze({
    label: 'V2 public serving lane (guest/member admission outcome, 4-option portfolio + C2 overlay + gateway ranking on the 5,544-route schedule v2 + 21 promoted air destinations)',
    lane: ARM_LANES.v2,
    env: Object.freeze({
      PLANNER_V2: 'on',
      PLANNER_V2_QUALITY_V55: 'on',
      FARE_MAP_BUDGET_HARDENING: 'on',
      FARE_MAP_VERIFICATION_BUDGET: '20',
      PUBLIC_V2_SERVING: 'off',
      EXPERIENCE_PORTFOLIO_V56: 'on',
      EXPERIENCE_PORTFOLIO_FLEX_V56: 'off',
      CATALOGUE_OVERLAY_C2_V56: 'on',
      GATEWAY_DISCOVERY_V56: 'on',
      REGISTRY_EXPANSION_PROMOTED_V56: 'on',
      SCHEDULE_PRESCREEN: 'off',
      SERPAPI_DISCOVERY: 'off',
      SERPAPI_EXPLORE: 'off'
    })
  })
});

function writeAtomicJson(filePath, data) {
  const target = path.resolve(filePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  const fd = fs.openSync(tmp, 'wx');
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw err;
  }
}

function loadDefaultLambdaSettings(settingsPath = DEFAULT_LAMBDA_SETTINGS_PATH) {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    return parsed && typeof parsed.settings === 'object' ? { ...parsed.settings } : {};
  } catch (_) {
    return {};
  }
}

function buildCampaignPlan({
  pairs = DEFAULT_PAIRS,
  validatedAirCityId = 'gvdi-bg-sofia',
  validatedAirDestination = 'SOF',
  validatedAirLabel = 'Validated new air market (Sofia, BG — YYZ->SOF)',
  includeDeferred = true,
  // The schedule aggregate is part of the signed plan: another file changes planHash and needs its own approval.
  scheduleSha256 = RETAINED_SCHEDULE.sha256
} = {}) {
  if (!/^[0-9a-f]{64}$/.test(String(scheduleSha256))) throw new Error('scheduleSha256 must be a sha256 hex digest');
  const configured = pairs.map(pair => {
    if (pair.pairId !== 'validated-air-market') return structuredClone(pair);
    return {
      ...structuredClone(pair),
      label: validatedAirLabel,
      validatedExpansionCityId: validatedAirCityId,
      query: { ...pair.query, preferredDestination: validatedAirDestination }
    };
  });
  const activePairs = configured.filter(p => p.ready);
  const deferredPairs = configured.filter(p => !p.ready);
  const scheduledSearches = activePairs.length * 2;
  const maxCombinedSends = scheduledSearches * MAX_SENDS_PER_SEARCH;
  const payload = {
    schema: CAMPAIGN_SCHEMA,
    approved: false,
    executed: false,
    publicServingDisabledDuringRun: true,
    // The V2 arm calls the public serving function in this process; the deployed PUBLIC_V2_SERVING stays off.
    v2ServingLane: ARM_LANES.v2,
    requestOrigin: PRODUCTION_REQUEST_ORIGIN,
    scheduleDataset: { routes: RETAINED_SCHEDULE.routes, sha256: scheduleSha256, setting: 'SCHEDULE_STATS_PATH' },
    promotedDestinations: PROMOTED_DESTINATIONS,
    stopOnCriticalFailure: true,
    budgetFlexDisabled: true,
    serpapiSendsAuthorized: 0,
    totalRegisteredPairs: configured.length,
    activePairsCount: activePairs.length,
    deferredPairsCount: deferredPairs.length,
    representativeCampaignComplete: deferredPairs.length === 0,
    limits: {
      maxSearches: MAX_SEARCHES,
      scheduledSearches,
      maxSendsPerSearch: MAX_SENDS_PER_SEARCH,
      maxCombinedSends: Math.min(MAX_COMBINED_SENDS, maxCombinedSends),
      worstCaseIgnavSends: Math.min(MAX_COMBINED_SENDS, maxCombinedSends),
      worstCaseIgnavUsd: Number((Math.min(MAX_COMBINED_SENDS, maxCombinedSends) * IGNAV_UNIT_USD).toFixed(4)),
      worstCaseNuiteeSends: Math.min(MAX_COMBINED_SENDS, maxCombinedSends),
      maxSerpapiSends: 0
    },
    armConfigs: ARM_CONFIGS,
    pairs: includeDeferred ? configured : activePairs
  };
  const planHash = crypto.createHash('sha256').update(JSON.stringify({
    schema: payload.schema,
    limits: payload.limits,
    v2ServingLane: payload.v2ServingLane,
    requestOrigin: payload.requestOrigin,
    scheduleDataset: payload.scheduleDataset,
    promotedDestinations: payload.promotedDestinations,
    stopOnCriticalFailure: payload.stopOnCriticalFailure,
    armConfigs: payload.armConfigs,
    pairs: payload.pairs
  })).digest('hex');
  return { ...payload, planHash };
}

function validateCampaignApproval(plan, approval, now = Date.now()) {
  const expiresAt = Date.parse(approval?.expiresAt);
  if (!approval || approval.schema !== APPROVAL_SCHEMA || approval.approved !== true ||
      approval.planHash !== plan.planHash || typeof approval.approvedBy !== 'string' || !approval.approvedBy.trim() ||
      !Number.isFinite(expiresAt) || now >= expiresAt ||
      !Number.isSafeInteger(approval.maxCombinedSends) || approval.maxCombinedSends < 1 ||
      approval.maxCombinedSends > MAX_COMBINED_SENDS || approval.maxCombinedSends > plan.limits.maxCombinedSends ||
      !Number.isFinite(approval.maxIgnavUsd) || approval.maxIgnavUsd <= 0 || approval.maxIgnavUsd > MAX_IGNAV_WORST_CASE_USD ||
      approval.serpapiSendsAuthorized !== 0 || approval.nuiteeBillingApproved !== true ||
      approval.publicServingOffConfirmed !== true) {
    throw new Error('Matching signed V55-vs-V2 live acceptance approval required before executing paid searches');
  }
  return {
    approvedBy: approval.approvedBy.trim(),
    maxCombinedSends: approval.maxCombinedSends,
    maxIgnavUsd: approval.maxIgnavUsd,
    expiresAt
  };
}

function assertPersistentQuotaConfig(env = process.env) {
  const flag = name => String(env?.[name] || '').trim().toLowerCase();
  const issues = [];
  if (flag('IGNAV_QUOTA_KILL') === 'on') issues.push('ignav-quota-killed');
  if (flag('NUITEE_QUOTA_KILL') === 'on') issues.push('nuitee-quota-killed');
  if (flag('IGNAV_QUOTA_ENABLED') !== 'on') issues.push('ignav-persistent-quota-disabled');
  if (flag('NUITEE_QUOTA_ENABLED') !== 'on') issues.push('nuitee-persistent-quota-disabled');
  const ignavCfg = ignavQuota._internal.config(env);
  const nuiteeCfg = nuiteeQuota.config(env);
  if (!ignavCfg) issues.push('ignav-persistent-quota-config-invalid');
  if (!nuiteeCfg) issues.push('nuitee-persistent-quota-config-invalid');
  if (issues.length) {
    throw new Error(`Persistent Ignav and Nuitee DynamoDB quota configuration is required before live campaign execution (${issues.join(', ')})`);
  }
  return {
    ignav: { table: ignavCfg.table, account: ignavCfg.account, fingerprint: ignavCfg.fingerprint },
    nuitee: { table: nuiteeCfg.table, account: nuiteeCfg.account, fingerprint: nuiteeCfg.fingerprint }
  };
}

function normalizeQueryForServing(pair) {
  const q = pair?.query || {};
  const origin = q.origin === 'YYZ' ? 'Toronto (YYZ)' : q.origin === 'LHR' ? 'London (LHR)' : q.origin;
  const base = {
    origin,
    currency: String(q.currency || 'CAD').toUpperCase(),
    budget: Number(q.budget),
    adults: Number(q.adults || 1),
    children: Number(q.children || 0),
    ...(Array.isArray(q.childrenAges) && q.childrenAges.length ? { childrenAges: [...q.childrenAges] } : {}),
    rooms: Number(q.rooms || 1),
    pool: String(q.pool || '1'),
    poolShow: String(q.poolShow || '3')
  };
  if (q.flexible === true) {
    base.month = q.month || String(q.departureDate || '').slice(0, 7);
    base.flexible = true;
  } else {
    if (q.departureDate) base.departureDate = q.departureDate;
    if (q.returnDate) base.returnDate = q.returnDate;
  }
  if (q.preferredDestination) base.preferredDestination = q.preferredDestination;
  return base;
}

function tourIsLiveVerified(tour) {
  if (!tour || typeof tour !== 'object') return false;
  if (tour.liveVerified === false || tour.verified === false) return false;
  const stops = Array.isArray(tour.stops) ? tour.stops : [];
  if (!stops.length) return false;
  const legs = Array.isArray(tour.legs) ? tour.legs : [];
  const hasStopHotelObj = stops.some(s => s && typeof s.hotel === 'object' && s.hotel !== null);
  const hasLegObj = legs.length > 0;
  if (hasStopHotelObj && !stops.every(s => s?.hotel?.livePriceVerified === true)) return false;
  if (hasLegObj && !legs.every(l => l?.liveFareVerified === true)) return false;
  if (!hasStopHotelObj && !hasLegObj && tour.liveVerified !== true) return false;
  return true;
}

function evaluateArmPayload(pair, arm, payload) {
  const issues = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      arm,
      ok: false,
      executed: false,
      cardCount: 0,
      distinctRoutes: 0,
      combinedSends: 0,
      checks: 0,
      latencyMs: null,
      issues: ['missing-or-malformed-payload']
    };
  }
  if (payload.executed !== true) issues.push('arm-not-executed');
  if (payload.ok !== true) issues.push('arm-execution-failed');
  if (payload.arm != null && payload.arm !== arm) issues.push('arm-identity-mismatch');

  const toursValid = Array.isArray(payload.tours);
  const tours = toursValid ? payload.tours : [];
  if (!toursValid) issues.push('malformed-tours-array');
  else if (tours.length === 0) issues.push('empty-recommendations');

  const budget = Number(pair?.query?.budget);
  const protectedCeiling = Math.floor(budget * 0.9 * 100) / 100;
  const currency = String(pair?.query?.currency || '').toUpperCase();

  if (!payload.sends || typeof payload.sends !== 'object') {
    issues.push('missing-send-accounting');
  }
  const ignavSends = Number(payload?.sends?.ignav);
  const nuiteeSends = Number(payload?.sends?.nuitee);
  const combinedRaw = payload?.sends?.combined;
  const sends = combinedRaw !== undefined ? Number(combinedRaw) : ignavSends + nuiteeSends;
  const serpapiSends = Number(payload?.sends?.serpapi ?? 0);
  const checks = Number(payload?.checks ?? payload?.diagnostics?.poolChecks);

  if (!Number.isSafeInteger(ignavSends) || ignavSends < 0 ||
      !Number.isSafeInteger(nuiteeSends) || nuiteeSends < 0 ||
      !Number.isSafeInteger(sends) || sends < 0) {
    issues.push('invalid-send-accounting');
  } else {
    if (sends !== ignavSends + nuiteeSends) issues.push('inconsistent-send-accounting');
    if (sends > MAX_SENDS_PER_SEARCH) issues.push('provider-send-cap-exceeded');
  }
  if (!Number.isSafeInteger(checks) || checks < 0 || checks > MAX_CANDIDATE_CHECKS) {
    issues.push('candidate-check-cap-exceeded');
  }
  if (!Number.isSafeInteger(serpapiSends) || serpapiSends !== 0) {
    issues.push('unexpected-serpapi-send');
  }
  if (!Number.isFinite(payload.latencyMs) || payload.latencyMs < 0) {
    issues.push('missing-or-invalid-latency');
  }

  // Strict arm attribution validation so V55 and V2 arms can never silently cross-attribute.
  const attr = payload.engineAttribution;
  if (!attr || typeof attr !== 'object') {
    issues.push('missing-engine-attribution');
  } else {
    if (attr.arm !== arm) issues.push('wrong-arm-attribution');
    if (attr.plannerV2Mode !== 'on') issues.push('planner-v2-not-active');
    if (arm === 'v55' && !['off', 'absent'].includes(attr.portfolioMode)) issues.push('v55-unexpected-portfolio-mode');
    if (arm === 'v2' && attr.portfolioMode !== 'on') issues.push('v2-portfolio-not-active');
    if (arm === 'v55' && attr.promotedDestinationsActive === true) issues.push('v55-unexpected-promoted-destinations');
  }
  // Runtime evidence only: the serving lane, audience and destination intelligence come from the served result.
  if (payload.lane !== ARM_LANES[arm]) issues.push('wrong-serving-lane');
  const intel = payload.diagnostics?.plannerV2?.destinationIntelligence || null;
  if (arm === 'v2') {
    const served = payload.publicV2;
    if (!served || served.audience !== pair?.audience || served.portfolio !== true) issues.push('public-v2-lane-not-served');
    if (intel?.c2 !== true) issues.push('c2-overlay-not-applied');
    if (intel?.gatewaySchedule !== true) issues.push('gateway-schedule-not-loaded');
    if (intel?.scheduleRoutes !== RETAINED_SCHEDULE.routes) issues.push('retained-schedule-not-loaded');
    if (!(intel?.usage?.scored > 0)) issues.push('gateway-ranking-not-consulted');
    if (attr?.promotedDestinationsCount !== PROMOTED_DESTINATIONS) issues.push('promoted-destinations-missing');
  } else {
    if (payload.publicV2) issues.push('v55-unexpected-public-v2');
    if (intel) issues.push('v55-unexpected-destination-intelligence');
  }
  const diagPortfolioMode = payload.diagnostics?.experiencePortfolio?.mode;
  if (arm === 'v55' && diagPortfolioMode && diagPortfolioMode !== 'off') {
    issues.push('v55-unexpected-portfolio-diagnostics');
  }
  if (arm === 'v2' && payload.diagnostics?.experiencePortfolio && diagPortfolioMode !== 'on') {
    issues.push('v2-portfolio-diagnostics-inactive');
  }

  const routeKeys = new Set();
  for (const tour of tours) {
    if (!tour || typeof tour !== 'object') {
      issues.push('malformed-tour-entry');
      continue;
    }
    const exactTotal = Number(tour?.displayBudget?.lineItems?.exactTotal ?? tour?.displayBudget?.exactTotal);
    const tourCurrency = String(tour?.displayBudget?.currency || tour?.currency || '').toUpperCase();
    if (!Number.isFinite(exactTotal) || exactTotal <= 0 || exactTotal > protectedCeiling + 0.01) {
      issues.push('protected-budget-violation:' + (tour?.portfolioRole || tour?.tourRole || 'unknown'));
    }
    if (!tourCurrency || (currency && tourCurrency !== currency)) {
      issues.push('currency-mismatch:' + (tourCurrency || 'missing'));
    }
    if (!tourIsLiveVerified(tour)) {
      issues.push('unverified-recommendation:' + (tour?.portfolioRole || tour?.tourRole || 'unknown'));
    }
    if (arm === 'v55' && tour.portfolioRole) {
      issues.push('v55-unexpected-portfolio-role:' + tour.portfolioRole);
    }
    if (arm === 'v2' && !VALID_PORTFOLIO_ROLES.has(tour.portfolioRole)) {
      issues.push('v2-missing-or-invalid-portfolio-role:' + (tour.portfolioRole || 'none'));
    }
    if (arm === 'v2' && !tour.bookingEvidence) {
      issues.push('missing-booking-evidence:' + (tour.portfolioRole || 'unknown'));
    }
    const stops = Array.isArray(tour.stops) ? tour.stops : [];
    const route = stops.map(s => s?.cityId).filter(Boolean).join('>');
    if (!stops.length || !route) {
      issues.push('malformed-tour-stops');
    } else if (tour?.portfolioRole !== 'comfort-upgrade') {
      if (routeKeys.has(route)) issues.push('duplicate-non-comfort-route:' + route);
      routeKeys.add(route);
    }
    if (tour?.portfolioRole === 'comfort-upgrade' && !tour?.originalVerifiedBaseline) {
      issues.push('comfort-upgrade-missing-baseline');
    }
  }
  return {
    arm,
    ok: issues.length === 0,
    executed: payload.executed === true,
    cardCount: tours.length,
    distinctRoutes: routeKeys.size,
    ignavSends: Number.isSafeInteger(ignavSends) ? ignavSends : 0,
    nuiteeSends: Number.isSafeInteger(nuiteeSends) ? nuiteeSends : 0,
    combinedSends: Number.isSafeInteger(sends) ? sends : 0,
    serpapiSends: Number.isSafeInteger(serpapiSends) ? serpapiSends : 0,
    checks: Number.isSafeInteger(checks) ? checks : 0,
    latencyMs: Number.isFinite(payload?.latencyMs) ? payload.latencyMs : null,
    issues
  };
}

function evaluatePairResult(pair, v55Payload, v2Payload) {
  const control = evaluateArmPayload(pair, 'v55', v55Payload);
  const treatment = evaluateArmPayload(pair, 'v2', v2Payload);
  const issues = [];
  if (Array.isArray(pair?.armOrder) && pair.armOrder.length === 2 &&
      Number.isSafeInteger(v55Payload?.orderIndex) && Number.isSafeInteger(v2Payload?.orderIndex)) {
    const firstArm = pair.armOrder[0];
    const firstIdx = firstArm === 'v55' ? v55Payload.orderIndex : v2Payload.orderIndex;
    const secondIdx = firstArm === 'v55' ? v2Payload.orderIndex : v55Payload.orderIndex;
    if (firstIdx >= secondIdx) issues.push('arm-execution-order-mismatch');
  }
  const combinedPairSends = control.combinedSends + treatment.combinedSends;
  if (combinedPairSends > MAX_SENDS_PER_SEARCH * 2) issues.push('pair-send-cap-exceeded');
  return {
    pairId: pair.pairId,
    armOrder: pair.armOrder,
    ok: control.ok && treatment.ok && issues.length === 0,
    control,
    treatment,
    combinedPairSends,
    issues
  };
}

function evaluateCampaignResult(plan, runResult) {
  const issues = [];
  if (!plan || !runResult || typeof runResult !== 'object') {
    return {
      ok: false,
      executedSearches: 0,
      totalIgnavSends: 0,
      totalNuiteeSends: 0,
      totalCombinedSends: 0,
      totalSerpapiSends: 0,
      pairResults: [],
      issues: ['missing-or-malformed-run-result']
    };
  }
  if (runResult.executed !== true) issues.push('campaign-not-executed');
  if (runResult.planHash !== plan.planHash) issues.push('campaign-plan-hash-mismatch');
  if (runResult.persistentQuotaEnforced !== true) issues.push('persistent-quota-not-enforced');
  if (runResult.stoppedEarly) {
    issues.push(`campaign-stopped:${runResult.stoppedEarly.pairId}:${runResult.stoppedEarly.arm || 'pair'}`);
  }

  const activePairs = (plan.pairs || []).filter(p => p.ready);
  const pairRuns = Array.isArray(runResult.pairs) ? runResult.pairs : [];
  if (pairRuns.length !== activePairs.length) {
    issues.push(`pair-count-mismatch:expected-${activePairs.length}-got-${pairRuns.length}`);
  }

  const pairResults = [];
  let executedSearches = 0;
  let totalIgnavSends = 0;
  let totalNuiteeSends = 0;
  let totalCombinedSends = 0;
  let totalSerpapiSends = 0;
  let prevLastOrder = -1;

  for (let i = 0; i < activePairs.length; i++) {
    const pair = activePairs[i];
    const pr = pairRuns[i];
    if (!pr || pr.pairId !== pair.pairId) {
      issues.push(`missing-or-out-of-order-pair:${pair.pairId}`);
      continue;
    }
    const evaluated = evaluatePairResult(pair, pr.arms?.v55, pr.arms?.v2);
    pairResults.push(evaluated);
    if (pr.arms?.v55?.executed === true) executedSearches += 1;
    if (pr.arms?.v2?.executed === true) executedSearches += 1;
    const minOrder = Math.min(pr.arms?.v55?.orderIndex ?? Infinity, pr.arms?.v2?.orderIndex ?? Infinity);
    const maxOrder = Math.max(pr.arms?.v55?.orderIndex ?? -1, pr.arms?.v2?.orderIndex ?? -1);
    if (Number.isFinite(minOrder) && minOrder <= prevLastOrder) {
      issues.push(`pair-sequence-overlap:${pair.pairId}`);
    }
    if (maxOrder > prevLastOrder) prevLastOrder = maxOrder;
    totalIgnavSends += evaluated.control.ignavSends + evaluated.treatment.ignavSends;
    totalNuiteeSends += evaluated.control.nuiteeSends + evaluated.treatment.nuiteeSends;
    totalCombinedSends += evaluated.combinedPairSends;
    totalSerpapiSends += evaluated.control.serpapiSends + evaluated.treatment.serpapiSends;
    if (!evaluated.ok) issues.push(`pair-failed:${pair.pairId}`);
  }

  // The retained schedule must change the V2 order somewhere in the campaign, and both public audiences must be served.
  const v2Arms = pairRuns.map(pr => pr?.arms?.v2).filter(a => a?.executed === true);
  const gatewayAdjusted = v2Arms.reduce((sum, a) => {
    const usage = a.diagnostics?.plannerV2?.destinationIntelligence?.usage;
    return sum + (Number(usage?.gatewayAdjusted) || 0) + (Number(usage?.onwardAdjusted) || 0);
  }, 0);
  if (!runResult.stoppedEarly) {
    if (gatewayAdjusted < 1) issues.push('retained-schedule-not-used-in-ranking');
    const audiences = new Set(v2Arms.map(a => a.publicV2?.audience));
    for (const audience of new Set(activePairs.map(p => p.audience))) {
      if (!audiences.has(audience)) issues.push('public-audience-not-served:' + audience);
    }
  }

  const expectedSearches = activePairs.length * 2;
  if (executedSearches !== expectedSearches || executedSearches > MAX_SEARCHES) {
    issues.push(`search-count-violation:expected-${expectedSearches}-got-${executedSearches}`);
  }
  const ceiling = Math.min(MAX_COMBINED_SENDS, plan.limits.maxCombinedSends, Number(runResult.approval?.maxCombinedSends || plan.limits.maxCombinedSends));
  if (totalCombinedSends > ceiling) issues.push('campaign-combined-send-cap-exceeded');
  if (totalSerpapiSends !== 0) issues.push('campaign-serpapi-send-violation');

  return {
    ok: issues.length === 0 && pairResults.length === activePairs.length && pairResults.every(p => p.ok),
    executedSearches,
    totalIgnavSends,
    totalNuiteeSends,
    totalCombinedSends,
    totalSerpapiSends,
    gatewayAdjusted,
    pairResults,
    issues
  };
}

// Loads the schedule aggregate exactly as the runtime does (SCHEDULE_STATS_PATH via loadScheduleIndex) and refuses
// anything but the pinned retained dataset. Runs before any paid send.
function verifyScheduleDataset(filePath, expected = RETAINED_SCHEDULE, now = Date.now()) {
  if (!filePath) throw new Error('--schedule-stats is required: the V2 arm needs the retained schedule aggregate');
  const resolved = path.resolve(filePath);
  const bytes = fs.readFileSync(resolved);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== expected.sha256) throw new Error(`Schedule aggregate is not the retained dataset (sha256 ${sha256})`);
  const index = scheduleIntelligence.loadScheduleIndex({ SCHEDULE_STATS_PATH: resolved }, { now });
  const routes = index?.routes?.size || 0;
  if (routes !== expected.routes) {
    throw new Error(`Schedule aggregate did not load through SCHEDULE_STATS_PATH with ${expected.routes} routes (got ${routes})`);
  }
  return { path: resolved, sha256, routes, expiresAt: index.expiresAt };
}

// Both lanes must be able to serve before anything is sent (public lane: budget, signing, durable quotas).
function assertPublicServingReady(env) {
  const serving = publicServing.servingPolicy(env);
  if (!serving || serving.budget.sends > MAX_SENDS_PER_SEARCH) {
    throw new Error('Public V2 serving policy is not satisfied (verification budget, booking-evidence signing, durable quotas)');
  }
  return serving;
}

// Critical failures stop the campaign: any arm or pair that fails its acceptance gate.
function criticalFailure(pair, arm, armRecord) {
  const evaluated = evaluateArmPayload(pair, arm, armRecord);
  return evaluated.ok ? null : { pairId: pair.pairId, arm, issues: evaluated.issues };
}

async function executeCampaign({
  plan = buildCampaignPlan(),
  approval,
  env = process.env,
  ledgerPath = null,
  outPath = null,
  now = Date.now(),
  scheduleStatsPath = null,
  teamSubHash = 'v55-vs-v2-acceptance-team',
  getGeneratedTourImpl = null,
  fareMapOptions = null,
  applyIgnavLiveFares = null,
  applyNuiteeLiveStays = null,
  quotaDynamo = null,
  quotaClock = null,
  fetchFn = null,
  fetch = null,
  getSecretValue = null,
  fareCache = undefined
} = {}) {
  const verifiedApproval = validateCampaignApproval(plan, approval, now);
  const lambdaDefaults = loadDefaultLambdaSettings();
  const baseEnv = {
    ...lambdaDefaults,
    ...env,
    ENABLE_GENERATED_TOUR_651A: 'true',
    ENABLE_FARE_MAP_OPTIMIZER: 'true',
    FARE_MAP_VERIFICATION_STAGE1: 'on',
    PUBLIC_V2_SERVING: 'off',
    EXPERIENCE_PORTFOLIO_FLEX_V56: 'off',
    SERPAPI_DISCOVERY: 'off',
    SERPAPI_EXPLORE: 'off'
  };
  const quotaSummary = assertPersistentQuotaConfig(baseEnv);
  const schedule = verifyScheduleDataset(scheduleStatsPath, plan.scheduleDataset, now);
  baseEnv.SCHEDULE_STATS_PATH = schedule.path;

  const activePairs = (plan.pairs || []).filter(p => p.ready);
  const scheduledSearches = activePairs.length * 2;
  if (!activePairs.length || scheduledSearches > MAX_SEARCHES) {
    throw new Error(`Invalid campaign search count: ${scheduledSearches} (max ${MAX_SEARCHES})`);
  }
  for (const pair of activePairs) {
    if (!['guest', 'member'].includes(pair.audience)) throw new Error(`Pair ${pair.pairId} has no public audience`);
  }
  const v2Env = { ...baseEnv, ...plan.armConfigs.v2.env };
  const serving = assertPublicServingReady(v2Env);

  const maxTotal = Math.min(MAX_COMBINED_SENDS, plan.limits.maxCombinedSends, verifiedApproval.maxCombinedSends);
  const experimentBudget = createExperimentBudget({
    experimentId: `v55-vs-v2-${plan.planHash.slice(0, 12)}`,
    maxIgnav: maxTotal,
    maxNuitee: maxTotal,
    maxTotal,
    minSearchReserveIgnav: 2,
    minSearchReserveNuitee: 1,
    ledgerPath
  });
  if (ledgerPath && !fs.existsSync(ledgerPath)) {
    experimentBudget.initializeLedger();
  }

  const getGeneratedTour = getGeneratedTourImpl || require('../../backend/services/domain/tours/generated-tour').getGeneratedTour;
  const prevEnable651A = process.env.ENABLE_GENERATED_TOUR_651A;
  process.env.ENABLE_GENERATED_TOUR_651A = 'true';

  const startedAt = new Date().toISOString();
  const executionOrder = [];
  const pairRuns = [];
  let orderIndex = 0;
  let stoppedEarly = null;

  const snapshot = (completed) => {
    const runResult = {
      schema: RUN_SCHEMA,
      planHash: plan.planHash,
      executed: true,
      completed,
      startedAt,
      completedAt: new Date().toISOString(),
      persistentQuotaEnforced: true,
      quota: quotaSummary,
      schedule,
      approval: {
        approvedBy: verifiedApproval.approvedBy,
        maxCombinedSends: verifiedApproval.maxCombinedSends,
        maxIgnavUsd: verifiedApproval.maxIgnavUsd
      },
      budgetSummary: experimentBudget.summary(),
      executionOrder,
      ...(stoppedEarly ? { stoppedEarly } : {}),
      pairs: pairRuns
    };
    const output = { ...runResult, evaluation: evaluateCampaignResult(plan, runResult) };
    if (outPath) writeAtomicJson(outPath, output);
    return output;
  };

  try {
    for (const pair of activePairs) {
      const pairArms = {};
      const pairRun = { pairId: pair.pairId, armOrder: pair.armOrder, audience: pair.audience, arms: pairArms };
      pairRuns.push(pairRun);
      for (const arm of pair.armOrder) {
        const armSpec = plan.armConfigs[arm];
        if (!armSpec) throw new Error(`Unknown campaign arm: ${arm}`);
        const armEnv = { ...baseEnv, ...armSpec.env };
        const servingQuery = { ...normalizeQueryForServing(pair), recommendationContract: 'v56',
          __gvRequestOrigin687B: PRODUCTION_REQUEST_ORIGIN };
        const beforeBudget = experimentBudget.summary();
        const telemetryRecords = [];
        const t0 = Date.now();
        const resolvedFareMap = typeof fareMapOptions === 'function'
          ? fareMapOptions(pair, arm, armEnv)
          : (fareMapOptions ? { ...fareMapOptions, env: armEnv } : { env: armEnv });

        const sharedOptions = {
          env: armEnv,
          experimentBudget,
          experimentSearchTag: `${pair.pairId}:${arm}`,
          experimentSearchReserve: { expectedIgnav: 2, expectedNuitee: 1 },
          fareMap: resolvedFareMap,
          ...(quotaDynamo ? { quotaDynamo, dynamo: quotaDynamo } : {}),
          ...(quotaClock ? { quotaClock, clock: quotaClock } : {}),
          ...(fetchFn ? { fetchFn } : {}),
          ...(fetch ? { fetch } : {}),
          ...(getSecretValue ? { getSecretValue } : {}),
          ...(fareCache !== undefined ? { fareCache } : {}),
          ...(applyIgnavLiveFares ? { applyIgnavLiveFares } : {}),
          ...(applyNuiteeLiveStays ? { applyNuiteeLiveStays } : {}),
          onVerification(record) { telemetryRecords.push(record); }
        };

        let response;
        let errorMessage = null;
        try {
          response = armSpec.lane === ARM_LANES.v2
            // The public lane exactly as the Function URL route serves an admitted guest or member (no team access).
            ? await publicServing.serveAdmitted({
              query: servingQuery,
              admission: { audience: pair.audience, budget: serving.budget, team: {} },
              contract: true,
              getGeneratedTour,
              options: sharedOptions,
              issueEvidence: tour => bookingEvidence.issue(tour, armEnv)
            })
            : await getGeneratedTour(servingQuery, { ...sharedOptions, plannerV2Mode: 'on', plannerV2Team: teamSubHash,
              liveCheckMaxSends: MAX_SENDS_PER_SEARCH });
        } catch (err) {
          errorMessage = err?.message || String(err);
          response = { ok: false, tours: [], reason: errorMessage, diagnostics: {} };
        }
        const latencyMs = Date.now() - t0;
        const afterBudget = experimentBudget.summary();
        const lastTelemetry = telemetryRecords.at(-1) || null;

        const budgetIgnavDelta = Math.max(0, (afterBudget.used?.ignav || 0) - (beforeBudget.used?.ignav || 0));
        const budgetNuiteeDelta = Math.max(0, (afterBudget.used?.nuitee || 0) - (beforeBudget.used?.nuitee || 0));
        const telemetryIgnav = Number(lastTelemetry?.usage?.ignav?.sends);
        const telemetryNuitee = Number(lastTelemetry?.usage?.nuitee?.sends);
        const ignavSends = Math.max(budgetIgnavDelta, Number.isSafeInteger(telemetryIgnav) ? telemetryIgnav : 0);
        const nuiteeSends = Math.max(budgetNuiteeDelta, Number.isSafeInteger(telemetryNuitee) ? telemetryNuitee : 0);
        const combinedSends = ignavSends + nuiteeSends;
        const checks = Number.isSafeInteger(lastTelemetry?.checks)
          ? lastTelemetry.checks
          : Number.isSafeInteger(response?.diagnostics?.poolChecks)
            ? response.diagnostics.poolChecks
            : (Array.isArray(lastTelemetry?.attempts) ? lastTelemetry.attempts.length : 0);

        // Attribution comes only from what the runtime reported; nothing is inferred from success or card shape.
        const portfolioDiagMode = response?.diagnostics?.experiencePortfolio?.mode || 'absent';
        const plannerV2Mode = response?.diagnostics?.plannerV2?.mode || 'absent';
        const promotedCount = Number(response?.diagnostics?.plannerV2?.promotedDestinations || 0);

        const armRecord = {
          executed: true,
          ok: response?.ok === true && !errorMessage,
          arm,
          lane: armSpec.lane,
          pairId: pair.pairId,
          orderIndex,
          latencyMs,
          reason: response?.reason || errorMessage || null,
          sends: {
            ignav: ignavSends,
            nuitee: nuiteeSends,
            combined: combinedSends,
            serpapi: 0
          },
          checks,
          tours: Array.isArray(response?.tours) ? response.tours : [],
          ...(response?.publicV2 ? { publicV2: response.publicV2 } : {}),
          ...(response?.noTrip ? { noTrip: response.noTrip } : {}),
          engineAttribution: {
            arm,
            plannerV2Mode,
            portfolioMode: portfolioDiagMode,
            promotedDestinationsActive: promotedCount > 0,
            promotedDestinationsCount: promotedCount
          },
          diagnostics: {
            plannerV2: response?.diagnostics?.plannerV2 || null,
            experiencePortfolio: response?.diagnostics?.experiencePortfolio || null,
            verification: response?.diagnostics?.verification || null,
            experimentBlockedPreDispatch: response?.diagnostics?.experimentBlockedPreDispatch === true
          }
        };
        pairArms[arm] = armRecord;
        executionOrder.push({ orderIndex, pairId: pair.pairId, arm, ok: armRecord.ok, combinedSends });
        orderIndex += 1;
        stoppedEarly = criticalFailure(pair, arm, armRecord);
        if (stoppedEarly) break;
        snapshot(false);
      }
      if (!stoppedEarly) {
        const pairEvaluation = evaluatePairResult(pair, pairArms.v55, pairArms.v2);
        if (!pairEvaluation.ok) stoppedEarly = { pairId: pair.pairId, arm: null, issues: pairEvaluation.issues };
      }
      if (stoppedEarly) break;
    }
  } catch (error) {
    stoppedEarly = { pairId: pairRuns.at(-1)?.pairId || null, arm: null, issues: ['runner-error:' + (error?.message || String(error))] };
  } finally {
    if (prevEnable651A === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A;
    else process.env.ENABLE_GENERATED_TOUR_651A = prevEnable651A;
  }

  return snapshot(!stoppedEarly);
}

async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'dry-run': { type: 'boolean', default: true },
      execute: { type: 'boolean', default: false },
      approval: { type: 'string' },
      ledger: { type: 'string' },
      'schedule-stats': { type: 'string' },
      'schedule-sha256': { type: 'string' },
      out: { type: 'string' }
    }
  });
  const plan = buildCampaignPlan(values['schedule-sha256'] ? { scheduleSha256: values['schedule-sha256'] } : {});
  if (values.execute) {
    if (!values.approval || !fs.existsSync(values.approval)) {
      throw new Error('Refusing --execute without an explicit signed --approval JSON file');
    }
    const approval = JSON.parse(fs.readFileSync(values.approval, 'utf8'));
    const result = await executeCampaign({
      plan,
      approval,
      env: process.env,
      ledgerPath: values.ledger || null,
      outPath: values.out || null,
      scheduleStatsPath: values['schedule-stats'] || null
    });
    const summary = {
      schema: result.schema,
      planHash: result.planHash,
      executed: result.executed,
      startedAt: result.startedAt,
      completedAt: result.completedAt,
      persistentQuotaEnforced: result.persistentQuotaEnforced,
      quota: result.quota,
      approval: result.approval,
      budgetSummary: result.budgetSummary,
      schedule: result.schedule,
      completed: result.completed,
      ...(result.stoppedEarly ? { stoppedEarly: result.stoppedEarly } : {}),
      executionOrder: result.executionOrder,
      evaluation: result.evaluation,
      ...(values.out ? { outPath: path.resolve(values.out) } : {})
    };
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    if (!result.evaluation?.ok) {
      process.exitCode = 1;
    }
    return result;
  }
  if (values.out) {
    writeAtomicJson(values.out, plan);
  }
  process.stdout.write(JSON.stringify(plan, null, 2) + '\n');
  return plan;
}

if (require.main === module) {
  Promise.resolve(main()).catch(err => {
    process.stderr.write((err?.message || String(err)) + '\n');
    process.exitCode = 1;
  });
}

module.exports = {
  CAMPAIGN_SCHEMA,
  APPROVAL_SCHEMA,
  RUN_SCHEMA,
  MAX_SEARCHES,
  MAX_SENDS_PER_SEARCH,
  MAX_COMBINED_SENDS,
  MAX_CANDIDATE_CHECKS,
  RETAINED_SCHEDULE,
  PROMOTED_DESTINATIONS,
  PRODUCTION_REQUEST_ORIGIN,
  ARM_LANES,
  DEFAULT_PAIRS,
  ARM_CONFIGS,
  buildCampaignPlan,
  validateCampaignApproval,
  assertPersistentQuotaConfig,
  normalizeQueryForServing,
  evaluateArmPayload,
  evaluatePairResult,
  evaluateCampaignResult,
  verifyScheduleDataset,
  executeCampaign,
  main
};
