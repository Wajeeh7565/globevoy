'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const acceptance = require('../../ops/global-expansion/v55-vs-v2-acceptance.cjs');
const gateway = require('../../backend/services/domain/schedules/gateway-connectivity-interface');

test('matched V55 vs V2 acceptance campaign enforces alternating pairs, spend ceilings, and fail-closed approval', () => {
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

  // Both arm configs enforce 20-send cap and keep public serving, flex, and SerpApi off
  for (const arm of ['v55', 'v2']) {
    const env = plan.armConfigs[arm].env;
    assert.equal(env.FARE_MAP_VERIFICATION_BUDGET, '20');
    assert.equal(env.PUBLIC_V2_SERVING, 'off');
    assert.equal(env.EXPERIENCE_PORTFOLIO_FLEX_V56, 'off');
    assert.equal(env.SERPAPI_DISCOVERY, 'off');
    assert.equal(env.SERPAPI_EXPLORE, 'off');
  }
  assert.equal(plan.armConfigs.v55.env.EXPERIENCE_PORTFOLIO_V56, 'off');
  assert.equal(plan.armConfigs.v2.env.EXPERIENCE_PORTFOLIO_V56, 'on');
  assert.equal(plan.armConfigs.v2.env.CATALOGUE_OVERLAY_C2_V56, 'on');
  assert.equal(plan.armConfigs.v2.env.GATEWAY_DISCOVERY_V56, 'on');

  const now = Date.parse('2026-12-10T15:00:00Z');
  const validApproval = {
    schema: acceptance.APPROVAL_SCHEMA,
    approved: true,
    approvedBy: 'owner',
    planHash: plan.planHash,
    expiresAt: '2026-12-11T15:00:00Z',
    maxCombinedSends: 200,
    maxIgnavUsd: 0.40,
    serpapiSendsAuthorized: 0,
    nuiteeBillingApproved: true,
    publicServingOffConfirmed: true
  };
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

test('matched pair evaluator verifies protected budget, distinct routes, Comfort baseline, and send caps', () => {
  const plan = acceptance.buildCampaignPlan();
  const pair = plan.pairs[1]; // tor-5000-solo, protected ceiling = 4500 CAD
  const goodV55 = {
    sends: { ignav: 11, nuitee: 8, combined: 19, serpapi: 0 },
    checks: 4,
    latencyMs: 12000,
    tours: [
      { tourRole: 'best-balance', currency: 'CAD', displayBudget: { lineItems: { exactTotal: 3800 }, currency: 'CAD' }, stops: [{ cityId: 'madrid-es' }] }
    ]
  };
  const goodV2 = {
    sends: { ignav: 11, nuitee: 8, combined: 19, serpapi: 0 },
    checks: 4,
    latencyMs: 11500,
    tours: [
      { portfolioRole: 'balanced-experience', currency: 'CAD', displayBudget: { lineItems: { exactTotal: 2200 }, currency: 'CAD' }, stops: [{ cityId: 'lisbon-pt' }] },
      { portfolioRole: 'maximum-savings', currency: 'CAD', displayBudget: { lineItems: { exactTotal: 1500 }, currency: 'CAD' }, stops: [{ cityId: 'chicago-us' }] },
      { portfolioRole: 'comfort-upgrade', originalVerifiedBaseline: { exactTotalDisplay: 2200 }, currency: 'CAD', displayBudget: { lineItems: { exactTotal: 2550 }, currency: 'CAD' }, stops: [{ cityId: 'lisbon-pt' }] },
      { portfolioRole: 'maximum-adventure', currency: 'CAD', displayBudget: { lineItems: { exactTotal: 3900 }, currency: 'CAD' }, stops: [{ cityId: 'lisbon-pt' }, { cityId: 'madrid-es' }] }
    ]
  };
  const res = acceptance.evaluatePairResult(pair, goodV55, goodV2);
  assert.equal(res.ok, true);
  assert.equal(res.combinedPairSends, 38);

  // Over protected budget (4600 > 4500), over send cap (21 > 20), missing Comfort baseline
  const badV2 = structuredClone(goodV2);
  badV2.sends.combined = 21;
  badV2.tours[3].displayBudget.lineItems.exactTotal = 4600;
  delete badV2.tours[2].originalVerifiedBaseline;
  const badRes = acceptance.evaluatePairResult(pair, goodV55, badV2);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.treatment.issues.includes('provider-send-cap-exceeded'));
  assert.ok(badRes.treatment.issues.includes('protected-budget-violation:maximum-adventure'));
  assert.ok(badRes.treatment.issues.includes('comfort-upgrade-missing-baseline'));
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
