'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  C2_OVERLAY_SCHEMA,
  C2_MASTER_SHA256,
  C2_BASELINE_COMMIT,
  C2_SEASONALITY_POLICY,
  c2CatalogueOverlayMode,
  validateC2Envelope,
  translateC2CatalogueOverlay,
  loadBundledC2Overlay
} = require('../../backend/services/domain/schedules/c2-catalogue-translator');
const {
  gatewayDiscoveryMode,
  createDestinationCatalogueAdapter,
  classifyGroup1Gateways,
  discoverGroup2Destinations
} = require('../../backend/services/domain/schedules/gateway-connectivity-interface');
const { prescreenMode } = require('../../backend/services/domain/schedules/schedule-intelligence');
const unifiedRegistry = require('../../backend/data/unified-city-registry-1000-668b.json');
const destinationMeta = require('../../backend/data/destination-meta');

const overlay = loadBundledC2Overlay();

test('GV-DI-500-I1: all V56/C2/schedule runtime flags default to off', () => {
  assert.equal(c2CatalogueOverlayMode({}), 'off');
  assert.equal(gatewayDiscoveryMode({}), 'off');
  assert.equal(prescreenMode({}), 'off');
});

test('GV-DI-500-I1: vendored C2 overlay preserves frozen master SHA-256 and contains zero provider keys or surface corridors', () => {
  const check = validateC2Envelope(overlay);
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.equal(overlay.schema, C2_OVERLAY_SCHEMA);
  assert.equal(overlay.sourceMasterSha256, C2_MASTER_SHA256);
  assert.equal(overlay.baselineCommit, C2_BASELINE_COMMIT);
  assert.equal(overlay.entries.length, 500);
  assert.equal(overlay.counts.registeredEligibleForOverlay, 414);
  assert.equal(overlay.counts.excludedProposed, 85);
  assert.equal(overlay.counts.excludedIdentityHold, 5);
  assert.equal(overlay.counts.flightMarketQuarantined, 18);
  assert.equal(overlay.counts.lodgingQuarantined, 40);
  assert.equal(overlay.counts.disputedAirportLodgingSnapshots, 3);

  for (const e of overlay.entries) {
    assert.deepEqual(e.activation, { bookable: false, origin_eligible: false, source: 'registry_only', prototypeEnabled: false });
    assert.equal(e.providerMappings, undefined, 'Vendored overlay must not ship provider keys');
    assert.equal(e.surfaceEdges, undefined, 'Vendored overlay must not ship surface corridors');
    assert.equal(e.surfaceCorridors, undefined);
    assert.equal(e.hotelCount, undefined, 'Vendored overlay must not ship quarantined hotel counts');
  }

  // Must not exist under public frontend assets
  assert.equal(fs.existsSync(path.join(__dirname, '../../frontend/gv-di-500-c2-overlay.json')), false);
  assert.equal(fs.existsSync(path.join(__dirname, '../../web/public/gv-di-500-c2-overlay.json')), false);
});

test('GV-DI-500-I1: translator preserves all 1,000 canonical registry identities, zero mutations, and shared-airport integrity', () => {
  const baseAdapter = createDestinationCatalogueAdapter(unifiedRegistry);
  const enrichedAdapter = createDestinationCatalogueAdapter(unifiedRegistry, {
    c2Overlay: overlay,
    env: { CATALOGUE_OVERLAY_C2_V56: 'on' }
  });

  assert.equal(baseAdapter.size, 1000);
  assert.equal(enrichedAdapter.size, 1000);
  assert.equal(enrichedAdapter.c2OverlayStatus.applied, true);
  assert.equal(enrichedAdapter.c2OverlayStatus.appliedCount, 414);
  assert.equal(enrichedAdapter.c2OverlayStatus.sourceMasterSha256, C2_MASTER_SHA256);

  // Every canonical registry field must be 100% immutable across all 1,000 cities
  const immutableFields = [
    'cityId', 'code', 'airportCodes', 'city', 'country', 'countryCode', 'region',
    'timeZone', 'lat', 'lng', 'destinationEligible', 'registryGroup', 'registrySubtype',
    'requiresGatewayTransfer', 'minStayNights', 'idealStayNights'
  ];
  for (const baseRec of baseAdapter.list()) {
    const got = enrichedAdapter.getByCityId(baseRec.cityId);
    assert.ok(got, `Missing registry cityId after overlay: ${baseRec.cityId}`);
    for (const field of immutableFields) {
      assert.deepEqual(got[field], baseRec[field], `Canonical field ${field} mutated on ${baseRec.cityId}`);
    }
  }

  // Shared-airport mappings (Calgary/Banff YYC, Osaka/Kyoto KIX, Madrid/Toledo MAD) remain intact
  assert.equal(enrichedAdapter.getByAirport('YYC').cityId, baseAdapter.getByAirport('YYC').cityId);
  assert.equal(enrichedAdapter.getByAirport('KIX').cityId, baseAdapter.getByAirport('KIX').cityId);
  assert.equal(enrichedAdapter.getByAirport('MAD').cityId, baseAdapter.getByAirport('MAD').cityId);
  assert.deepEqual(
    enrichedAdapter.getAllByAirport('YYC').map(r => r.cityId),
    baseAdapter.getAllByAirport('YYC').map(r => r.cityId)
  );
});

test('GV-DI-500-I1: standalone loading of C2 overlay or projection as primary catalogue is strictly forbidden', () => {
  const directOverlay = createDestinationCatalogueAdapter(overlay);
  assert.equal(directOverlay.size, 0);
  assert.equal(directOverlay.rejectedReason, 'c2-standalone-load-forbidden');

  const translated = translateC2CatalogueOverlay({ overlay, registry: unifiedRegistry });
  assert.equal(translated.ok, true);
  const directTranslated = createDestinationCatalogueAdapter(translated);
  assert.equal(directTranslated.size, 0);
  assert.equal(directTranslated.rejectedReason, 'c2-standalone-load-forbidden');

  const rawProjectionEnvelope = {
    schema: 'gv-destination-intelligence-catalogue-v1',
    status: 'offline_proposed_contract_no_production_loader',
    sourceMasterSha256: C2_MASTER_SHA256,
    entries: overlay.entries
  };
  const directProjection = createDestinationCatalogueAdapter(rawProjectionEnvelope);
  assert.equal(directProjection.size, 0);
  assert.equal(directProjection.rejectedReason, 'c2-standalone-load-forbidden');
});

test('GV-DI-500-I1: proposed identities (85), identity holds (5), flight-market holds (18), and disputed lodging (3/40) remain safely quarantined', () => {
  const translated = translateC2CatalogueOverlay({ overlay, registry: unifiedRegistry });
  assert.equal(translated.ok, true);
  assert.equal(translated.stats.translatedForOverlay, 414);
  assert.equal(translated.stats.excludedProposed, 85);
  assert.equal(translated.stats.excludedIdentityHold, 1); // chengdu-cn (other 4 holds are proposed -> excludedProposed)
  assert.equal(translated.stats.flightMarketQuarantinedTracked, 18);
  assert.equal(translated.stats.lodgingQuarantinedTracked, 40);
  assert.equal(translated.stats.disputedAirportLodgingTracked, 3);

  const enrichedAdapter = createDestinationCatalogueAdapter(unifiedRegistry, {
    c2Overlay: overlay,
    env: { CATALOGUE_OVERLAY_C2_V56: 'on' }
  });

  // Proposed new destinations cannot activate or enter the catalogue
  for (const proposedId of ['gvdi-id-ubud', 'gvdi-ec-puerto-ayora', 'gvdi-au-yulara', 'gvdi-uz-khiva', 'gvdi-au-airlie-beach']) {
    assert.equal(enrichedAdapter.getByCityId(proposedId), null, `Proposed destination ${proposedId} must not enter adapter`);
  }

  // Identity-held registered city (chengdu-cn) MUST NOT receive C2 overlay enrichment
  const chengdu = enrichedAdapter.getByCityId('chengdu-cn');
  assert.ok(chengdu, 'Canonical registry chengdu-cn must remain intact');
  assert.equal(chengdu.c2OverlayMeta, undefined, 'Identity-held chengdu-cn must not be enriched');
  assert.equal(chengdu.experienceIntelligence, undefined);

  // Disputed flight-market and lodging-quarantined cities carry explicit quarantine flags and zero provider-key overrides
  for (const disputedLodgingId of ['lecce-it', 'swakopmund-na', 'georgetown-gy']) {
    const rec = enrichedAdapter.getByCityId(disputedLodgingId);
    assert.ok(rec?.c2OverlayMeta?.quarantine?.lodgingQuarantined === true);
    assert.ok(rec?.c2OverlayMeta?.quarantine?.disputedAirportLodgingSnapshot === true);
  }
  const kandy = enrichedAdapter.getByCityId('kandy-lk');
  assert.equal(kandy?.c2OverlayMeta?.quarantine?.flightMarketHold, true);
});

test('GV-DI-500-I1: exact cityId + countryCode matching forbids airport-based fallback and rejects cross-country spoofing', () => {
  const spoofedOverlay = structuredClone(overlay);
  // Attempt to inject wrong countryCode on an existing cityId (lisbon-pt -> ES)
  const lisbon = spoofedOverlay.entries.find(e => e.destinationId === 'lisbon-pt');
  lisbon.countryCode = 'ES';
  // Attempt to inject a bogus cityId with an airport code in the name
  spoofedOverlay.entries.push({
    ...structuredClone(lisbon),
    destinationId: 'fake-airport-only',
    cityId: 'yyc',
    countryCode: 'CA',
    status: 'registered_offline_metadata',
    quarantine: { identityHold: false, flightMarketHold: false, lodgingQuarantined: false }
  });

  const translated = translateC2CatalogueOverlay({ overlay: spoofedOverlay, registry: unifiedRegistry });
  assert.equal(translated.ok, true);
  assert.equal(translated.stats.excludedCountryMismatch, 1);
  assert.equal(translated.stats.excludedNotInRegistry, 1);
  assert.equal(translated.records.some(r => r.cityId === 'lisbon-pt'), false);
  assert.equal(translated.records.some(r => r.cityId === 'yyc'), false);

  // Verify exactCityCountryOnly also disables airport fallback directly on createDestinationCatalogueAdapter
  const baseAdapter = createDestinationCatalogueAdapter(unifiedRegistry, {
    enrichmentSource: {
      exactCityCountryOnly: true,
      records: [{ cityId: 'nonexistent-city-id', countryCode: 'CA', airportCodes: ['YYC'], themes: ['spoofed-theme'] }]
    }
  });
  assert.equal(baseAdapter.getByCityId('calgary-ca').themes.includes('spoofed-theme'), false);
});

test('GV-DI-500-I1: malformed envelopes, hash mismatches, non-dormant activation, and model estimates fail closed', () => {
  // 1. Hash mismatch
  const badHash = { ...structuredClone(overlay), sourceMasterSha256: '0'.repeat(64) };
  assert.equal(validateC2Envelope(badHash).ok, false);
  const adapterBadHash = createDestinationCatalogueAdapter(unifiedRegistry, {
    c2Overlay: badHash,
    env: { CATALOGUE_OVERLAY_C2_V56: 'on' }
  });
  assert.equal(adapterBadHash.size, 1000);
  assert.equal(adapterBadHash.c2OverlayStatus.applied, false);
  assert.ok(adapterBadHash.c2OverlayStatus.errors.some(e => e.startsWith('source-master-sha256-mismatch')));

  // 2. Non-dormant activation flag
  const nonDormant = structuredClone(overlay);
  nonDormant.entries[0].activation.bookable = true;
  assert.equal(validateC2Envelope(nonDormant).ok, false);

  // 3. Forbidden model_derived_estimate
  const badEstimate = structuredClone(overlay);
  badEstimate.entries[0].experience.evidenceTypes.history = 'model_derived_estimate';
  assert.equal(validateC2Envelope(badEstimate).ok, false);

  // 4. Forbidden surface corridors field
  const withSurface = structuredClone(overlay);
  withSurface.entries[0].surfaceEdges = [{ from: 'a', to: 'b' }];
  assert.equal(validateC2Envelope(withSurface).ok, false);

  // 5. Invalid month classification
  const badMonth = structuredClone(overlay);
  badMonth.entries[0].seasonality.monthly['6'] = 'peak_invented';
  assert.equal(validateC2Envelope(badMonth).ok, false);
});

test('GV-DI-500-I1: qualitative experience matching preserves editorial nominations without numeric scores and keeps unknown neutral', () => {
  const enrichedAdapter = createDestinationCatalogueAdapter(unifiedRegistry, {
    c2Overlay: overlay,
    env: { CATALOGUE_OVERLAY_C2_V56: 'on' }
  });

  // Find a registered city with ZERO numerical experience scores but WITH editorial nominations (e.g. from the 91 registry cities lacking numeric scores)
  const zeroNumWithNom = enrichedAdapter.list().find(r =>
    r.experienceIntelligence &&
    r.experienceIntelligence.coverage.knownDimensions === 0 &&
    Object.keys(r.experienceIntelligence.editorialNominations).length >= 2
  );
  assert.ok(zeroNumWithNom, 'Must find registered city with zero numerical scores and editorial nominations');
  const nomCats = Object.keys(zeroNumWithNom.experienceIntelligence.editorialNominations);
  assert.equal(zeroNumWithNom.experienceIntelligence.fixedPanelMean, null);
  assert.equal(zeroNumWithNom.experienceIntelligence.scores[nomCats[0]], null, 'Editorial nomination must NEVER become a numeric score');

  const matchNom = enrichedAdapter.matchInterests(zeroNumWithNom, [nomCats[0], nomCats[1]]);
  assert.equal(matchNom.score, 1);
  assert.deepEqual(matchNom.qualitative.editorialNominated, [nomCats[0], nomCats[1]]);
  assert.equal(matchNom.qualitative.provenance[nomCats[0]].calibratedScore, null);
  assert.ok(matchNom.qualitative.provenance[nomCats[0]].sourceRefs.length > 0);

  // Unknown category on the same city MUST stay neutral (0.5), never penalized as 0
  const unknownCat = zeroNumWithNom.experienceIntelligence.unknownCategories[0];
  assert.ok(unknownCat);
  const matchUnknown = enrichedAdapter.matchInterests(zeroNumWithNom, [unknownCat]);
  assert.equal(matchUnknown.score, 0.5);
  assert.equal(matchUnknown.neutral, true);
  assert.deepEqual(matchUnknown.qualitative.unknown, [unknownCat]);

  // Supported low assessment (e.g. legacy 1-2 rating) is distinguished from both positive and unknown
  const withLow = enrichedAdapter.list().find(r =>
    r.experienceIntelligence &&
    r.experienceIntelligence.supportedLow.length > 0 &&
    r.experienceIntelligence.supportedPositive.length > 0
  );
  assert.ok(withLow, 'Must find city with both supported positive and supported low legacy ratings');
  const posCat = withLow.experienceIntelligence.supportedPositive[0];
  const lowCat = withLow.experienceIntelligence.supportedLow[0];
  const mPos = enrichedAdapter.matchInterests(withLow, [posCat]);
  const mLow = enrichedAdapter.matchInterests(withLow, [lowCat]);
  assert.equal(mPos.score, 1);
  assert.deepEqual(mPos.qualitative.supportedPositive, [posCat]);
  assert.equal(mLow.score, 0.15);
  assert.deepEqual(mLow.qualitative.supportedLow, [lowCat]);
  assert.ok(mLow.score < 0.5 && 0.5 < mPos.score, 'Supported low (0.15) < Unknown neutral (0.5) < Supported positive/nominated (1.0)');
});

test('GV-DI-500-I1: seasonality translates known states per policy and fixes partial-month unknown to { score: 0.5, known: false }', () => {
  const legacyAdapter = createDestinationCatalogueAdapter(unifiedRegistry, { enrichmentSource: destinationMeta });
  const enrichedAdapter = createDestinationCatalogueAdapter(unifiedRegistry, {
    c2Overlay: overlay,
    env: { CATALOGUE_OVERLAY_C2_V56: 'on' }
  });

  // Find a city with BOTH known and unknown months in C2 (partial-month seasonality)
  const partialCity = enrichedAdapter.list().find(r => {
    const states = r.seasonalStates ? Object.values(r.seasonalStates) : [];
    return states.includes('recommended') && states.includes('unknown');
  });
  assert.ok(partialCity, 'Must find city with partial-month known + unknown seasonality');
  const recMonth = Object.entries(partialCity.seasonalStates).find(([, s]) => s === 'recommended')[0];
  const unkMonth = Object.entries(partialCity.seasonalStates).find(([, s]) => s === 'unknown')[0];

  const recOut = enrichedAdapter.seasonSuitability(partialCity, `2027-${recMonth}`);
  assert.deepEqual(recOut, { score: C2_SEASONALITY_POLICY.stateScores.recommended, known: true, state: 'recommended', advisoryOnly: true });

  const unkOut = enrichedAdapter.seasonSuitability(partialCity, `2027-${unkMonth}`);
  assert.deepEqual(unkOut, { score: 0.5, known: false, state: 'unknown', advisoryOnly: true });

  // Kathmandu June (low) & November (recommended)
  const ktm = enrichedAdapter.getByCityId('kathmandu-np');
  assert.deepEqual(enrichedAdapter.seasonSuitability(ktm, '2027-06'), { score: 0.25, known: true, state: 'low', advisoryOnly: true });
  assert.deepEqual(enrichedAdapter.seasonSuitability(ktm, '2027-11'), { score: 1, known: true, state: 'recommended', advisoryOnly: true });

  // Legacy path (without C2 overlay) remains 100% unchanged
  const legacyLisbon = legacyAdapter.getByCityId('lisbon-pt');
  assert.equal(legacyLisbon.seasonalStates, undefined);
  assert.equal(legacyLisbon.experienceIntelligence, undefined);
});

test('GV-DI-500-I1: default-off C2 overlay leaves adapter and V55 off-path serving byte-identical with zero extra provider calls', async () => {
  // 1. Adapter off-mode parity
  const baseAdapter = createDestinationCatalogueAdapter(unifiedRegistry);
  const offAdapter = createDestinationCatalogueAdapter(unifiedRegistry, {
    c2Overlay: overlay,
    env: {} // CATALOGUE_OVERLAY_C2_V56 unset -> 'off'
  });
  assert.equal(offAdapter.c2OverlayStatus.mode, 'off');
  assert.equal(offAdapter.c2OverlayStatus.applied, false);
  assert.deepEqual(offAdapter.list(), baseAdapter.list());

  // 2. End-to-end V55 off-path serving parity (zero additional provider calls)
  const { ARMS, buildCases, runArm } = require('../performance/v55-quality-benchmark.cjs');
  const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
  const fixture = buildCases().find(c => c.id.startsWith('LHR|4000'));

  async function runWithEnv(extraEnv) {
    const arm = { ...ARMS[3], env: { ...ARMS[3].env, FARE_MAP_VERIFICATION_STAGE1: 'off', ...extraEnv } };
    const { rows: [row] } = await runArm(arm, [fixture], 3, (query, options) => getGeneratedTour(query, options));
    return {
      cards: row.shownCards.map(c => ({ title: c.title, role: c.role, price: c.exactTotal })),
      ignav: row.ignavHttpCalls,
      nuitee: row.nuiteeHttpCalls
    };
  }

  const baseline = await runWithEnv({});
  const withDefaultOff = await runWithEnv({ CATALOGUE_OVERLAY_C2_V56: 'off', GATEWAY_DISCOVERY_V56: 'off', SCHEDULE_PRESCREEN: 'off' });
  assert.deepEqual(withDefaultOff, baseline);
});

test('GV-DI-500-I1: representative offline comparison with vs without C2 enrichment on dynamic Group 2 discovery (zero live calls)', () => {
  const baseAdapter = createDestinationCatalogueAdapter(unifiedRegistry);
  const c2Adapter = createDestinationCatalogueAdapter(unifiedRegistry, {
    c2Overlay: overlay,
    env: { CATALOGUE_OVERLAY_C2_V56: 'on' }
  });

  // Representative comparison: Porto (OPO), Seville (SVQ), Fes (FEZ) from Lisbon (LIS) with culture+history+food interests
  const withoutC2 = discoverGroup2Destinations({
    gatewayCode: 'LIS',
    originCode: 'YYZ',
    travelMonth: '2027-05',
    interests: ['culture', 'history', 'food'],
    scheduleIndex: null,
    catalogueAdapter: baseAdapter,
    maxResults: 10
  });
  const withC2 = discoverGroup2Destinations({
    gatewayCode: 'LIS',
    originCode: 'YYZ',
    travelMonth: '2027-05',
    interests: ['culture', 'history', 'food'],
    scheduleIndex: null,
    catalogueAdapter: c2Adapter,
    maxResults: 10
  });

  assert.equal(withoutC2.impliesLowPrice, false);
  assert.equal(withC2.impliesLowPrice, false);
  assert.equal(withoutC2.destinations.every(d => d.matchedInterests.length === 0), true, 'Base registry without themes matches 0 interests');
  assert.ok(withC2.destinations.some(d => d.matchedInterests.length >= 2), 'C2 qualitative enrichment matches customer interests');
  assert.ok(withC2.destinations[0].group2Score > withoutC2.destinations[0].group2Score);
});
