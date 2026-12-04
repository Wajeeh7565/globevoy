'use strict';
// GV-REC-V2-INTEGRATION: the V2 planner's cities from GlobeVoy's own registry and city intelligence (444 eligible
// destinations). Everything here is GlobeVoy data already used by the current engine:
//   stay limits   the registry's recommended minimum/maximum nights (the current engine's stayLimits, min 2)
//   depth         how much later nights still add (concave stay value): deeper for cities recommended for longer
//   attractiveness selection score, hotel quality (Agoda supply summary: counts and ratings, no prices) and theme
//                 strength (city intelligence)
//   preferences   the traveller's requested themes (query.themes / query.vibes) against the city's theme scores
//   season        a heuristic, stated as such: no per-month climate data exists yet. Beach and nature cities are
//                 favoured in their hemisphere's warm months and discounted in its cold months (x0.88-1.08);
//                 tropical and other cities are neutral.
const opt = require('../fare-map/fare-map-optimizer');
const I = opt._internal;
const THEMES = ['nature', 'food', 'culture', 'beach', 'nightlife', 'relaxation', 'adventure', 'shopping', 'history', 'family'];
const PROFILE_ALIASES = { 'portland-us-pdx': 'portland-us' };
const pilot = require('../../../data/city-interest-evidence-003.json');
const evidenceByCity = new Map();
for (const item of pilot.evidence) {
  if (!evidenceByCity.has(item.cityId)) evidenceByCity.set(item.cityId, []);
  evidenceByCity.get(item.cityId).push(item);
}
let intel = null;
function intelFor(cityId) { if (!intel) intel = new Map((require('../../../data/city-intelligence-510c.json').records || []).map(r => [r.cityId, r])); return intel.get(cityId) || null; }

function season(row, month, themes) {
  const lat = Number(row.unifiedRegistry?.latitude), m = Number(String(month).slice(5, 7));
  if (!Number.isFinite(lat) || !m || Math.abs(lat) < 23.5) return 1;
  const warm = lat > 0 ? m >= 5 && m <= 9 : m >= 11 || m <= 3;
  const cold = lat > 0 ? m === 12 || m <= 2 : m >= 6 && m <= 8;
  const outdoor = Math.max(themes.beach || 0, themes.nature || 0) >= 4;
  if (!outdoor) return 1;
  return warm ? 1.08 : cold ? 0.88 : 1;
}

function preferenceFit(themes, wanted, evidence = []) {
  if (!wanted.length) return 1;
  const weights = wanted.map(theme => Number.isFinite(themes[theme])
    ? 0.85 + 0.3 * Math.min(1, Math.max(0, themes[theme] / 5))
    : evidence.some(item => item.theme === theme) ? 1.05 : 1);
  return weights.reduce((total, weight) => total + weight, 0) / weights.length;
}

function effectiveStayLimits(destination = {}) {
  const maxNights = Math.min(10, Number(destination.maximumRecommendedNights) || 7);
  return { minNights: Math.min(maxNights, Math.max(2, Number(destination.minimumRecommendedNights) || 2)), maxNights };
}

function cityFromRow(row, { wanted = [] } = {}) {
  const u = row.unifiedRegistry, profileCityId = PROFILE_ALIASES[u.cityId] || u.cityId;
  const themes = intelFor(profileCityId)?.themeScores || {};
  const interestEvidence = evidenceByCity.get(u.cityId) || [];
  const { minNights, maxNights } = effectiveStayLimits(u.destination);
  const hotelQuality = I.hotelQuality(row);
  const themeStrength = Math.max(0, ...Object.values(themes).map(Number).filter(Number.isFinite)) / 5;
  const attractiveness = 0.45 * Math.min(1, (Number(u.selectionScore) || 60) / 100) + 0.3 * hotelQuality + 0.25 * themeStrength;
  const pref = preferenceFit(themes, wanted, interestEvidence);
  return { code: I.code(row), cityId: u.cityId, name: u.displayName, countryCode: String(u.countryCode || '').toUpperCase(), region: u.destination?.regionCluster || null,
    family: I.regionFamily(row), latitude: u.latitude, longitude: u.longitude, minNights, maxNights, depth: Math.min(0.92, 0.7 + 0.03 * maxNights),
    themes, vibes: I.cityVibes(profileCityId), profileCityId, interestEvidence, interestEvidenceAsOf: pilot.asOf, hotelQuality, attractiveness, preferenceFit: pref, row,
    value: month => Number((attractiveness * pref * season(row, month, themes)).toFixed(4)), season: month => season(row, month, themes) };
}

// All eligible destinations, or those whose code is in `codes`; never the origin itself.
function catalogue({ codes = null, exclude = [], wanted = [] } = {}) {
  const skip = new Set(exclude), want = codes ? new Set(codes) : null, seen = new Set(), out = [];
  for (const row of I.rows().filter(I.eligible)) {
    const c = I.code(row);
    if (!c || seen.has(c) || skip.has(c) || (want && !want.has(c))) continue;
    seen.add(c); out.push(cityFromRow(row, { wanted }));
  }
  return out;
}
const wantedThemes = query => [...new Set(String(query.themes || query.vibes || '').toLowerCase().split(/[,\s]+/).filter(t => THEMES.includes(t)))];

module.exports = { catalogue, cityFromRow, wantedThemes, season, preferenceFit, effectiveStayLimits, THEMES };
