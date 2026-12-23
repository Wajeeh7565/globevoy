'use strict';
// Adapter from GlobeVoy registry + collector data to the engine's plain inputs. Uses the
// optimizer's own registry selection, eligibility, quality and region helpers so the engine
// considers exactly the destinations production may recommend (no separate lists).
const opt = require('../fare-map/fare-map-optimizer.js');
const graph = require('../routing/global-route-graph');
const I = opt._internal;

const HOTEL_TAX = 1.05;          // same planning uplift as the optimizer
const REGIONAL_MARGIN = 1.15;    // no Price Index: regional estimate plus 15%
const DEFAULT_LEVEL = 1.3;
const MIN_GOOD_HOTELS = 5;       // no Price Index and fewer good hotels: excluded

let intel = null;
function themeWow(cityId) {
  intel = intel || new Map((require('../../../data/city-intelligence-510c.json').records || []).map(r => [r.cityId, r]));
  const t = Object.values(intel.get(cityId)?.themeScores || {}).map(Number).filter(Number.isFinite);
  if (!t.length) return null;
  // Strongest theme and breadth of strong themes, each 0-1.
  return 0.6 * Math.max(...t) / 5 + 0.4 * t.filter(v => v >= 4).length / t.length;
}

function themeScore(cityId, theme) { themeWow(cityId); return Number(intel.get(cityId)?.themeScores?.[theme]) || 0; }

// priceIndex: Map cityId -> summary with levelRatio (Price Index rows, PI#city).
function buildCities(priceIndex = new Map()) {
  const cities = new Map(), excluded = { noHotelEvidence: 0, noCoordinates: 0 };
  for (const row of I.rows().filter(I.eligible)) {
    const code = I.code(row), u = row.unifiedRegistry; if (!code || cities.has(code)) continue;
    if (![u.latitude, u.longitude].every(Number.isFinite)) { excluded.noCoordinates++; continue; }
    const level = Number(priceIndex.get(u.cityId)?.levelRatio), base = graph._internal.nightlyUsd(row);
    let nightlyUsd, hotelSource;
    if (Number.isFinite(level) && level > 0) { nightlyUsd = base * level * HOTEL_TAX; hotelSource = 'price-index'; }
    else if ((I.cityAccommodation(row)?.good3to4Stars || 0) >= MIN_GOOD_HOTELS) { nightlyUsd = base * DEFAULT_LEVEL * HOTEL_TAX * REGIONAL_MARGIN; hotelSource = 'regional-estimate'; }
    else { excluded.noHotelEvidence++; continue; }
    const d = u.destination || {};
    const wowTheme = themeWow(u.cityId), sel = Number(u.selectionScore);
    cities.set(code, {
      code, cityId: u.cityId, name: u.displayName, countryCode: String(u.countryCode || '').toUpperCase(), region: I.regionFamily(row), cluster: String(d.regionCluster || u.worldRegion || '').toLowerCase(),
      lat: u.latitude, lon: u.longitude, nightlyUsd: Math.round(nightlyUsd * 100) / 100, hotelSource,
      stayMin: Number(d.minimumRecommendedNights) || 2, stayMax: Number(d.maximumRecommendedNights) || 35,
      quality: I.hotelQuality(row),
      wow: wowTheme == null ? (Number.isFinite(sel) ? sel / 100 : 0.5) : (Number.isFinite(sel) ? 0.5 * wowTheme + 0.5 * sel / 100 : wowTheme)
    });
  }
  return { cities, excluded };
}

function resolveOrigin(text) {
  const origin = graph.resolveAnyOrigin(text); if (!origin) return null;
  const row = opt._originRegistryRow(I.rows(), origin), code = I.code(row) || origin.airportCode;
  const codes = [...new Set([code, origin.airportCode, String(origin.cityId || '').replace(/^global-city-/, '').toUpperCase(), ...(row?.unifiedRegistry?.origin?.airportCodes || [])].filter(c => /^[A-Z]{3}$/.test(c || '')))];
  return { label: text, homeCode: code, codes, countryCode: String(origin.countryCode || '').toUpperCase(), lat: origin.latitude, lon: origin.longitude, cityId: origin.cityId };
}

// Snapshot (ops/fare-map/record-snapshot.mjs format) -> flat fare list.
function snapshotFares(snapshot) {
  const out = [];
  for (const list of Object.values(snapshot.partitions || {})) for (const f of list) out.push(f);
  for (const [k, list] of Object.entries(snapshot.dates || {})) {
    const [pair] = k.split('|'), [from, to] = pair.split('>');
    for (const r of list) out.push({ ...r, origin: r.origin || from, destination: r.destination || to });
  }
  return out;
}

module.exports = { themeScore, buildCities, resolveOrigin, snapshotFares, constants: { HOTEL_TAX, REGIONAL_MARGIN, DEFAULT_LEVEL, MIN_GOOD_HOTELS } };
