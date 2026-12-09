'use strict';

// GV-DI-500-I1 — Pure, deterministic C2-to-V56 offline catalogue overlay translator.
//
// Standing invariants:
//   - Existing 1,000-city registry (unified-city-registry-1000-668b.json) is the sole authoritative base.
//   - Exact cityId + countryCode match ONLY; airport-based fallback is strictly forbidden.
//   - Never mutates canonical IDs, coordinates, airports, provider keys, stay nights, or bookable eligibility.
//   - Refuses standalone loading as a bookable catalogue; excludes all 85 proposed and 5 identity-held rows.
//   - Enforces quarantine visibility for all 18 flight-market holds and 40 lodging quarantines (including 3
//     reviewed airport-indexed snapshots) with zero provider keys or surface corridors in the overlay.
//   - Preserves qualitative experience_nominations with provenance without converting them to numeric scores.
//   - Preserves unknown monthly seasonality as { score: 0.5, known: false } (never penalized as 0.35 or marked known).
//   - Default-off behind CATALOGUE_OVERLAY_C2_V56=off.

const fs = require('node:fs');
const path = require('node:path');

const C2_OVERLAY_SCHEMA = 'gv-di-500-c2-runtime-overlay-v1';
const C2_PROJECTION_SCHEMA = 'gv-destination-intelligence-catalogue-v1';
const C2_MASTER_SHA256 = 'fa63014e5c60ea9d5376c06cedf8f819e62811ab0557f51a029f2af74d5add94';
const C2_BASELINE_COMMIT = '903bdcfe8395cdf4516b796c2fa41559f2283d9a';
const OVERLAY_MODES = new Set(['off', 'shadow', 'on']);
const SHA256_RE = /^[a-f0-9]{64}$/;
const COUNTRY_RE = /^[A-Z]{2}$/;
const VALID_MONTH_STATES = new Set(['recommended', 'shoulder', 'low', 'unknown']);

const C2_EXPERIENCE_CATEGORIES = Object.freeze([
  'history', 'culture', 'architecture', 'nature', 'beaches', 'adventure', 'food', 'shopping', 'nightlife',
  'relaxation', 'wildlife', 'mountains', 'family_travel', 'luxury_travel', 'budget_travel', 'photography',
  'religious_spiritual'
]);

const VALID_EVIDENCE_TYPES = new Set([
  'existing_globevoy_assessment',
  'legacy_zero_outside_1_to_5',
  'unknown'
]);

// Explicitly documented experimental advisory mapping for known C2 seasonality labels.
// 'unknown' intentionally maps to null so it is NEVER written into numeric seasonalScores and always
// resolves to { score: 0.5, known: false, state: 'unknown', advisoryOnly: true }.
const C2_SEASONALITY_POLICY = Object.freeze({
  version: 'gv-di-500-c2-seasonality-advisory-v1',
  advisoryOnly: true,
  doesNotGateFlightsOrAvailability: true,
  stateScores: Object.freeze({
    recommended: 1.0,
    shoulder: 0.65,
    low: 0.25,
    unknown: null
  }),
  unknownFallback: Object.freeze({ score: 0.5, known: false, state: 'unknown', advisoryOnly: true })
});

const CATEGORY_ALIASES = Object.freeze({
  beach: 'beaches',
  beaches: 'beaches',
  family: 'family_travel',
  family_travel: 'family_travel',
  luxury: 'luxury_travel',
  luxury_travel: 'luxury_travel',
  budget: 'budget_travel',
  budget_travel: 'budget_travel',
  religious: 'religious_spiritual',
  spiritual: 'religious_spiritual',
  religious_spiritual: 'religious_spiritual',
  mountain: 'mountains',
  mountains: 'mountains',
  culinary: 'food',
  gastronomy: 'food',
  food: 'food',
  historic: 'history',
  history: 'history',
  cultural: 'culture',
  culture: 'culture',
  art: 'culture',
  architecture: 'architecture',
  nature: 'nature',
  outdoors: 'adventure',
  adventure: 'adventure',
  shopping: 'shopping',
  nightlife: 'nightlife',
  relax: 'relaxation',
  wellness: 'relaxation',
  relaxation: 'relaxation',
  wildlife: 'wildlife',
  safari: 'wildlife',
  photography: 'photography'
});

function c2CatalogueOverlayMode(env = process.env) {
  const mode = String(env?.CATALOGUE_OVERLAY_C2_V56 || '').trim().toLowerCase();
  return OVERLAY_MODES.has(mode) ? mode : 'off';
}

function normalizeInterestCategory(token) {
  const cleaned = String(token || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!cleaned) return null;
  return CATEGORY_ALIASES[cleaned] || cleaned;
}

function isDormantActivation(activation) {
  return Boolean(
    activation &&
    typeof activation === 'object' &&
    activation.bookable === false &&
    activation.origin_eligible === false &&
    activation.prototypeEnabled === false
  );
}

function validateC2Envelope(envelope, { expectedMasterSha256 = C2_MASTER_SHA256 } = {}) {
  const errors = [];
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    return { ok: false, errors: ['envelope-must-be-object'] };
  }

  const schema = envelope.schema;
  const isRuntimeOverlay = schema === C2_OVERLAY_SCHEMA;
  const isRawProjection = schema === C2_PROJECTION_SCHEMA &&
    envelope.status === 'offline_proposed_contract_no_production_loader';

  if (!isRuntimeOverlay && !isRawProjection) {
    errors.push(`unsupported-c2-schema:${String(schema || 'missing')}`);
  }

  const sha = String(envelope.sourceMasterSha256 || '').trim().toLowerCase();
  if (!SHA256_RE.test(sha)) {
    errors.push('invalid-source-master-sha256-format');
  } else if (expectedMasterSha256 && sha !== String(expectedMasterSha256).trim().toLowerCase()) {
    errors.push(`source-master-sha256-mismatch:expected=${expectedMasterSha256}:got=${sha}`);
  }

  if (envelope.baselineCommit && envelope.baselineCommit !== C2_BASELINE_COMMIT) {
    errors.push(`unexpected-baseline-commit:${envelope.baselineCommit}`);
  }

  if (!Array.isArray(envelope.entries) || envelope.entries.length === 0) {
    errors.push('missing-or-empty-entries');
    return { ok: false, errors };
  }

  const seenDestIds = new Set();
  for (let i = 0; i < envelope.entries.length; i++) {
    const entry = envelope.entries[i];
    if (!entry || typeof entry !== 'object') {
      errors.push(`entry-not-object:${i}`);
      continue;
    }
    const destId = String(entry.destinationId || '').trim();
    if (!destId) {
      errors.push(`entry-missing-destinationId:${i}`);
    } else if (seenDestIds.has(destId)) {
      errors.push(`duplicate-destinationId:${destId}`);
    } else {
      seenDestIds.add(destId);
    }

    if (!isDormantActivation(entry.activation)) {
      errors.push(`non-dormant-activation:${destId || i}`);
    }

    if (Object.prototype.hasOwnProperty.call(entry, 'surfaceEdges') ||
        Object.prototype.hasOwnProperty.call(entry, 'surfaceCorridors')) {
      errors.push(`forbidden-surface-corridors:${destId || i}`);
    }

    const countryCode = String(entry.countryCode || '').trim().toUpperCase();
    if (!COUNTRY_RE.test(countryCode)) {
      errors.push(`invalid-country-code:${destId || i}`);
    }

    // Validate seasonality monthly states strictly
    const monthly = isRuntimeOverlay ? entry.seasonality?.monthly : entry.seasonality;
    if (!monthly || typeof monthly !== 'object') {
      errors.push(`missing-seasonality:${destId || i}`);
    } else {
      for (let m = 1; m <= 12; m++) {
        const state = monthly[String(m)];
        if (!VALID_MONTH_STATES.has(state)) {
          errors.push(`invalid-month-state:${destId || i}:m${m}=${String(state)}`);
          break;
        }
      }
    }

    // Validate experience scores and reject any model_derived_estimate
    const scores = entry.experience?.scores;
    if (!scores || typeof scores !== 'object') {
      errors.push(`missing-experience-scores:${destId || i}`);
    } else {
      const evTypes = entry.experience?.evidenceTypes;
      for (const cat of C2_EXPERIENCE_CATEGORIES) {
        const v = scores[cat];
        if (v !== null && v !== undefined && (!Number.isFinite(v) || v < 0 || v > 10)) {
          errors.push(`invalid-experience-score:${destId || i}:${cat}`);
          break;
        }
        if (evTypes && evTypes[cat] !== undefined) {
          if (!VALID_EVIDENCE_TYPES.has(evTypes[cat])) {
            errors.push(`invalid-evidence-type:${destId || i}:${cat}=${String(evTypes[cat])}`);
            break;
          }
          if (evTypes[cat] === 'existing_globevoy_assessment' && !Number.isFinite(v)) {
            errors.push(`missing-calibrated-value:${destId || i}:${cat}`);
            break;
          }
          if (evTypes[cat] !== 'existing_globevoy_assessment' && v !== null && v !== undefined) {
            errors.push(`non-null-uncalibrated-value:${destId || i}:${cat}`);
            break;
          }
        }
      }
    }

    if (errors.length >= 25) break;
  }

  if (errors.length) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    schema,
    release: envelope.release || 'GV-DI-500-C2',
    sourceMasterSha256: sha,
    sourceProjectionSha256: envelope.sourceProjectionSha256 || null,
    entryCount: envelope.entries.length
  };
}

function buildExperienceIntelligence(entry, masterNominations = null) {
  const rawScores = entry.experience?.scores || {};
  const rawEvTypes = entry.experience?.evidenceTypes || null;
  const rawNoms = entry.experience?.nominations || masterNominations || {};

  const scores = {};
  const supportedPositive = [];
  const supportedLow = [];
  const legacyZeroCategories = [];
  const editorialNominations = {};

  for (const [rawCat, rawNom] of Object.entries(rawNoms)) {
    const cat = normalizeInterestCategory(rawCat);
    if (!cat || cat === 'budget_travel') continue;
    if (!rawNom || rawNom.relevant !== true) continue;
    const refs = Array.isArray(rawNom.sourceRefs)
      ? rawNom.sourceRefs
      : (Array.isArray(rawNom.source_refs) ? rawNom.source_refs : []);
    if (!refs.length) continue;
    editorialNominations[cat] = {
      relevant: true,
      sourceRefs: [...new Set(refs.map(String))].sort(),
      basis: 'editorial nomination; intensity uncalibrated'
    };
  }

  const unknownCategories = [];
  let knownDimensions = 0;

  for (const cat of C2_EXPERIENCE_CATEGORIES) {
    const val = rawScores[cat] ?? null;
    const evType = rawEvTypes ? rawEvTypes[cat] : (val !== null ? 'existing_globevoy_assessment' : 'unknown');
    scores[cat] = val;

    if (evType === 'existing_globevoy_assessment' && Number.isFinite(val)) {
      knownDimensions++;
      if (cat !== 'budget_travel') {
        if (val >= 5.0) supportedPositive.push(cat);
        else supportedLow.push(cat);
      }
    } else if (evType === 'legacy_zero_outside_1_to_5') {
      legacyZeroCategories.push(cat);
      if (!editorialNominations[cat]) unknownCategories.push(cat);
    } else {
      if (cat !== 'budget_travel' && !editorialNominations[cat]) {
        unknownCategories.push(cat);
      }
    }
  }

  const fixedPanelMean = Number.isFinite(entry.experience?.fixedPanelMean)
    ? entry.experience.fixedPanelMean
    : null;
  const coverage = entry.experience?.coverage
    ? {
        knownDimensions: entry.experience.coverage.knownDimensions ?? entry.experience.coverage.known_dimensions ?? knownDimensions,
        totalDimensions: entry.experience.coverage.totalDimensions ?? entry.experience.coverage.total_dimensions ?? C2_EXPERIENCE_CATEGORIES.length,
        coverageFraction: entry.experience.coverage.coverageFraction ?? entry.experience.coverage.coverage_fraction ?? Number((knownDimensions / C2_EXPERIENCE_CATEGORIES.length).toFixed(6)),
        comparableFixedPanel: fixedPanelMean !== null
      }
    : {
        knownDimensions,
        totalDimensions: C2_EXPERIENCE_CATEGORIES.length,
        coverageFraction: Number((knownDimensions / C2_EXPERIENCE_CATEGORIES.length).toFixed(6)),
        comparableFixedPanel: fixedPanelMean !== null
      };

  // Qualitative theme tokens: union of supported calibrated positives and editorial nominations.
  // Never includes supportedLow (legacy 1-2) and never fabricates numeric scores for nominations.
  const qualitativeThemes = [...new Set([
    ...supportedPositive,
    ...Object.keys(editorialNominations)
  ])];

  return {
    themes: qualitativeThemes,
    experienceIntelligence: {
      schema: 'gv-di-500-c2-experience-qualitative-v1',
      scores,
      fixedPanelMean,
      coverage,
      supportedPositive,
      supportedLow,
      editorialNominations,
      legacyZeroCategories,
      unknownCategories
    }
  };
}

function buildSeasonalityTranslation(entry) {
  const rawMonthly = entry.seasonality?.monthly || entry.seasonality || {};
  const seasonalStates = {};
  const seasonalScores = {};
  let knownMonths = 0;
  let unknownMonths = 0;

  for (let m = 1; m <= 12; m++) {
    const padded = String(m).padStart(2, '0');
    const state = rawMonthly[String(m)] || rawMonthly[padded] || 'unknown';
    seasonalStates[padded] = state;
    const score = C2_SEASONALITY_POLICY.stateScores[state];
    if (score !== null && score !== undefined) {
      seasonalScores[padded] = score;
      knownMonths++;
    } else {
      unknownMonths++;
    }
  }

  const activityProfiles = Array.isArray(entry.seasonality?.activityProfiles)
    ? entry.seasonality.activityProfiles.map(p => ({
        activity: String(p.activity || ''),
        suitableMonths: Array.isArray(p.suitableMonths) ? [...p.suitableMonths] : [],
        sourceRef: p.sourceRef || null
      }))
    : [];

  return {
    seasonalStates,
    seasonalScores,
    seasonNotesDoNotGate: true,
    activityProfiles,
    knownMonths,
    unknownMonths
  };
}

/**
 * Pure, deterministic translator from C2 runtime overlay (or C2 offline projection + optional master)
 * into an exact-match-only enrichment package for `createDestinationCatalogueAdapter`.
 */
function translateC2CatalogueOverlay({
  overlay,
  registry,
  expectedMasterSha256 = C2_MASTER_SHA256,
  master = null
} = {}) {
  if (!registry || !Array.isArray(registry.records) || registry.records.length === 0) {
    return { ok: false, errors: ['authoritative-registry-required'], records: [], excluded: [], stats: null };
  }

  const validation = validateC2Envelope(overlay, { expectedMasterSha256 });
  if (!validation.ok) {
    return { ok: false, errors: validation.errors, records: [], excluded: [], stats: null };
  }

  // Optional master nomination lookup when translating a raw C2 offline-catalogue-projection.json
  const masterNomsById = new Map();
  if (master && Array.isArray(master.destinations)) {
    for (const d of master.destinations) {
      if (d?.destination_id && d.experience_nominations) {
        masterNomsById.set(d.destination_id, d.experience_nominations);
      }
    }
  }

  const regByCityId = new Map();
  for (const row of registry.records) {
    if (row?.cityId) {
      regByCityId.set(String(row.cityId).trim().toLowerCase(), row);
    }
  }

  const records = [];
  const excluded = [];
  const stats = {
    sourceMasterSha256: validation.sourceMasterSha256,
    sourceSchema: validation.schema,
    release: validation.release,
    registryAuthoritativeCount: regByCityId.size,
    totalC2Entries: overlay.entries.length,
    translatedForOverlay: 0,
    excludedProposed: 0,
    excludedIdentityHold: 0,
    excludedNotInRegistry: 0,
    excludedCountryMismatch: 0,
    flightMarketQuarantinedTracked: 0,
    lodgingQuarantinedTracked: 0,
    disputedAirportLodgingTracked: 0,
    entriesWithEditorialNominations: 0,
    entriesWithoutNumericalScores: 0,
    entriesWithoutNumericalScoresWithNominations: 0,
    knownSeasonalityMonths: 0,
    unknownSeasonalityMonths: 0
  };

  for (const entry of overlay.entries) {
    const destId = String(entry.destinationId || '').trim();
    const rawCityId = entry.cityId ? String(entry.cityId).trim().toLowerCase() : null;
    const countryCode = String(entry.countryCode || '').trim().toUpperCase();
    const identityHold = Boolean(
      entry.quarantine?.identityHold ||
      entry.providerMappings?.reason === 'offline_identity_hold'
    );
    const flightMarketHold = Boolean(
      entry.quarantine?.flightMarketHold ||
      entry.providerMappings?.reason === 'flight_market_requires_registry_owner_review'
    );
    const lodgingQuarantined = Boolean(entry.quarantine?.lodgingQuarantined);
    const disputedAirportLodgingSnapshot = Boolean(entry.quarantine?.disputedAirportLodgingSnapshot);

    if (flightMarketHold) stats.flightMarketQuarantinedTracked++;
    if (lodgingQuarantined) stats.lodgingQuarantinedTracked++;
    if (disputedAirportLodgingSnapshot) stats.disputedAirportLodgingTracked++;

    if (!rawCityId) {
      stats.excludedProposed++;
      excluded.push({ destinationId: destId, cityId: null, countryCode, reason: 'proposed-research-only' });
      continue;
    }

    if (identityHold || entry.status !== 'registered_offline_metadata') {
      stats.excludedIdentityHold++;
      excluded.push({ destinationId: destId, cityId: rawCityId, countryCode, reason: 'identity-hold-or-research-only' });
      continue;
    }

    // Exact cityId and countryCode match ONLY against authoritative registry (zero airport fallback)
    const regRow = regByCityId.get(rawCityId);
    if (!regRow) {
      stats.excludedNotInRegistry++;
      excluded.push({ destinationId: destId, cityId: rawCityId, countryCode, reason: 'missing-in-authoritative-registry' });
      continue;
    }

    const regCountry = String(regRow.countryCode || '').trim().toUpperCase();
    if (regCountry !== countryCode) {
      stats.excludedCountryMismatch++;
      excluded.push({ destinationId: destId, cityId: rawCityId, countryCode, expectedCountryCode: regCountry, reason: 'country-code-mismatch' });
      continue;
    }

    const exp = buildExperienceIntelligence(entry, masterNomsById.get(destId) || null);
    const seas = buildSeasonalityTranslation(entry);

    if (Object.keys(exp.experienceIntelligence.editorialNominations).length > 0) {
      stats.entriesWithEditorialNominations++;
    }
    if (exp.experienceIntelligence.coverage.knownDimensions === 0) {
      stats.entriesWithoutNumericalScores++;
      if (Object.keys(exp.experienceIntelligence.editorialNominations).length > 0) {
        stats.entriesWithoutNumericalScoresWithNominations++;
      }
    }
    stats.knownSeasonalityMonths += seas.knownMonths;
    stats.unknownSeasonalityMonths += seas.unknownMonths;

    records.push({
      cityId: rawCityId,
      catalogueId: destId,
      countryCode: regCountry,
      themes: exp.themes,
      seasonalScores: seas.seasonalScores,
      seasonalStates: seas.seasonalStates,
      seasonNotesDoNotGate: true,
      activityProfiles: seas.activityProfiles,
      experienceIntelligence: exp.experienceIntelligence,
      c2OverlayMeta: {
        schema: validation.schema,
        release: validation.release,
        sourceMasterSha256: validation.sourceMasterSha256,
        destinationId: destId,
        status: 'registered_offline_metadata',
        activation: { bookable: false, origin_eligible: false, source: 'registry_only', prototypeEnabled: false },
        quarantine: {
          identityHold: false,
          flightMarketHold,
          lodgingQuarantined,
          disputedAirportLodgingSnapshot
        }
      }
    });
    stats.translatedForOverlay++;
  }

  return {
    ok: true,
    errors: [],
    exactCityCountryOnly: true,
    standaloneLoadForbidden: true,
    schema: 'gv-di-500-c2-translated-enrichment-v1',
    sourceMasterSha256: validation.sourceMasterSha256,
    release: validation.release,
    seasonalityPolicy: C2_SEASONALITY_POLICY,
    records,
    excluded,
    stats
  };
}

let cachedBundledOverlay = null;
function loadBundledC2Overlay() {
  if (!cachedBundledOverlay) {
    const filePath = path.join(__dirname, '../../../data/gv-di-500-c2-overlay.json');
    cachedBundledOverlay = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  return cachedBundledOverlay;
}

module.exports = {
  C2_OVERLAY_SCHEMA,
  C2_PROJECTION_SCHEMA,
  C2_MASTER_SHA256,
  C2_BASELINE_COMMIT,
  C2_EXPERIENCE_CATEGORIES,
  C2_SEASONALITY_POLICY,
  c2CatalogueOverlayMode,
  normalizeInterestCategory,
  validateC2Envelope,
  translateC2CatalogueOverlay,
  loadBundledC2Overlay
};
