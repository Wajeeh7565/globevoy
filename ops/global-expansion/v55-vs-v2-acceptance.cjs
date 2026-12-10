'use strict';

// Matched V55 (control) vs V2 (treatment) live acceptance campaign manifest,
// fail-closed execution gate, and invariant evaluator.
//
// Default mode (--dry-run) makes ZERO network or AWS calls.
// Live execution (--execute --approval <file>) is strictly refused without an
// explicit owner-signed approval JSON within the 12-search / 240-send ceiling.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseArgs } = require('node:util');

const CAMPAIGN_SCHEMA = 'gv-v55-vs-v2-acceptance-campaign-v1';
const APPROVAL_SCHEMA = 'gv-v55-vs-v2-acceptance-approval-v1';
const MAX_SEARCHES = 12;
const MAX_SENDS_PER_SEARCH = 20;
const MAX_COMBINED_SENDS = 240;
const IGNAV_UNIT_USD = 0.002;
const MAX_IGNAV_WORST_CASE_USD = 0.48;

const DEFAULT_PAIRS = Object.freeze([
  {
    pairId: 'tor-1500-solo',
    label: 'Toronto solo C$1,500',
    armOrder: ['v55', 'v2'],
    ready: true,
    query: {
      origin: 'YYZ',
      currency: 'CAD',
      budget: 1500,
      adults: 1,
      children: 0,
      rooms: 1,
      departureDate: '2027-03-04',
      returnDate: '2027-03-11',
      flexible: true,
      pool: '1'
    }
  },
  {
    pairId: 'tor-5000-solo',
    label: 'Toronto solo C$5,000',
    armOrder: ['v2', 'v55'],
    ready: true,
    query: {
      origin: 'YYZ',
      currency: 'CAD',
      budget: 5000,
      adults: 1,
      children: 0,
      rooms: 1,
      departureDate: '2027-03-04',
      returnDate: '2027-03-18',
      flexible: true,
      pool: '1'
    }
  },
  {
    pairId: 'tor-2500-family',
    label: 'Toronto family C$2,500',
    armOrder: ['v55', 'v2'],
    ready: true,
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
      flexible: true,
      pool: '1'
    }
  },
  {
    pairId: 'lon-4000-couple',
    label: 'London couple £4,000',
    armOrder: ['v2', 'v55'],
    ready: true,
    query: {
      origin: 'LHR',
      currency: 'GBP',
      budget: 4000,
      adults: 2,
      children: 0,
      rooms: 1,
      departureDate: '2027-03-04',
      returnDate: '2027-03-14',
      flexible: true,
      pool: '1'
    }
  },
  {
    pairId: 'validated-air-market',
    label: 'Validated new air market (Sofia, BG — YYZ->SOF)',
    armOrder: ['v55', 'v2'],
    ready: true,
    validatedExpansionCityId: 'gvdi-bg-sofia',
    query: {
      origin: 'YYZ',
      currency: 'CAD',
      budget: 2600,
      adults: 1,
      children: 0,
      rooms: 1,
      departureDate: '2027-03-04',
      returnDate: '2027-03-07',
      flexible: false,
      preferredDestination: 'SOF',
      pool: '1'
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
    env: Object.freeze({
      PLANNER_V2_QUALITY_V55: 'on',
      FARE_MAP_BUDGET_HARDENING: 'on',
      FARE_MAP_VERIFICATION_BUDGET: '20',
      PUBLIC_V2_SERVING: 'off',
      EXPERIENCE_PORTFOLIO_V56: 'off',
      EXPERIENCE_PORTFOLIO_FLEX_V56: 'off',
      CATALOGUE_OVERLAY_C2_V56: 'off',
      GATEWAY_DISCOVERY_V56: 'off',
      SCHEDULE_PRESCREEN: 'off',
      SERPAPI_DISCOVERY: 'off',
      SERPAPI_EXPLORE: 'off'
    })
  }),
  v2: Object.freeze({
    label: 'V2 integrated treatment (4-option portfolio + C2 overlay + 5,544-route schedule v2)',
    env: Object.freeze({
      PLANNER_V2_QUALITY_V55: 'on',
      FARE_MAP_BUDGET_HARDENING: 'on',
      FARE_MAP_VERIFICATION_BUDGET: '20',
      PUBLIC_V2_SERVING: 'off',
      EXPERIENCE_PORTFOLIO_V56: 'on',
      EXPERIENCE_PORTFOLIO_FLEX_V56: 'off',
      CATALOGUE_OVERLAY_C2_V56: 'on',
      GATEWAY_DISCOVERY_V56: 'on',
      SCHEDULE_PRESCREEN: 'off',
      SERPAPI_DISCOVERY: 'off',
      SERPAPI_EXPLORE: 'off'
    })
  })
});

function buildCampaignPlan({
  pairs = DEFAULT_PAIRS,
  validatedAirCityId = 'gvdi-bg-sofia',
  validatedAirDestination = 'SOF',
  validatedAirLabel = 'Validated new air market (Sofia, BG — YYZ->SOF)',
  includeDeferred = true
} = {}) {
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

function evaluateArmPayload(pair, arm, payload) {
  const issues = [];
  const tours = Array.isArray(payload?.tours) ? payload.tours : [];
  const budget = Number(pair.query?.budget);
  const protectedCeiling = Math.floor(budget * 0.9 * 100) / 100;
  const currency = String(pair.query?.currency || '').toUpperCase();
  const sends = Number(payload?.sends?.combined ?? ((payload?.sends?.ignav || 0) + (payload?.sends?.nuitee || 0)));
  const checks = Number(payload?.checks ?? payload?.diagnostics?.poolChecks ?? 0);

  if (!Number.isFinite(sends) || sends > MAX_SENDS_PER_SEARCH) issues.push('provider-send-cap-exceeded');
  if (!Number.isFinite(checks) || checks > 8) issues.push('candidate-check-cap-exceeded');
  if (Number(payload?.sends?.serpapi || 0) > 0) issues.push('unexpected-serpapi-send');

  const routeKeys = new Set();
  for (const tour of tours) {
    const exactTotal = Number(tour?.displayBudget?.lineItems?.exactTotal ?? tour?.displayBudget?.exactTotal);
    const tourCurrency = String(tour?.displayBudget?.currency || tour?.currency || '').toUpperCase();
    if (!Number.isFinite(exactTotal) || exactTotal <= 0 || exactTotal > protectedCeiling + 0.01) {
      issues.push('protected-budget-violation:' + (tour?.portfolioRole || tour?.tourRole || 'unknown'));
    }
    if (currency && tourCurrency && tourCurrency !== currency) {
      issues.push('currency-mismatch:' + tourCurrency);
    }
    const route = (tour?.stops || []).map(s => s.cityId).join('>');
    if (tour?.portfolioRole !== 'comfort-upgrade' && route) {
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
    cardCount: tours.length,
    distinctRoutes: routeKeys.size,
    combinedSends: sends,
    checks,
    latencyMs: Number.isFinite(payload?.latencyMs) ? payload.latencyMs : null,
    issues
  };
}

function evaluatePairResult(pair, v55Payload, v2Payload) {
  const control = evaluateArmPayload(pair, 'v55', v55Payload);
  const treatment = evaluateArmPayload(pair, 'v2', v2Payload);
  return {
    pairId: pair.pairId,
    armOrder: pair.armOrder,
    ok: control.ok && treatment.ok,
    control,
    treatment,
    combinedPairSends: control.combinedSends + treatment.combinedSends
  };
}

function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'dry-run': { type: 'boolean', default: true },
      execute: { type: 'boolean', default: false },
      approval: { type: 'string' },
      out: { type: 'string' }
    }
  });
  const plan = buildCampaignPlan();
  if (values.execute) {
    if (!values.approval || !fs.existsSync(values.approval)) {
      throw new Error('Refusing --execute without an explicit signed --approval JSON file');
    }
    const approval = JSON.parse(fs.readFileSync(values.approval, 'utf8'));
    validateCampaignApproval(plan, approval);
    throw new Error('Live campaign execution requires explicit runtime operator invocation with verified production credentials');
  }
  if (values.out) {
    fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
    fs.writeFileSync(path.resolve(values.out), JSON.stringify(plan, null, 2) + '\n');
  }
  process.stdout.write(JSON.stringify(plan, null, 2) + '\n');
}

if (require.main === module) {
  try { main(); }
  catch (err) { process.stderr.write(err.message + '\n'); process.exitCode = 1; }
}

module.exports = {
  CAMPAIGN_SCHEMA,
  APPROVAL_SCHEMA,
  MAX_SEARCHES,
  MAX_SENDS_PER_SEARCH,
  MAX_COMBINED_SENDS,
  DEFAULT_PAIRS,
  ARM_CONFIGS,
  buildCampaignPlan,
  validateCampaignApproval,
  evaluateArmPayload,
  evaluatePairResult
};
