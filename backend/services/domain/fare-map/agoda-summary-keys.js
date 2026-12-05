'use strict';

// GV-REC-V2-V49: stable city identities for the Agoda city accommodation summary.
//
// The summary (backend/data/agoda-city-accommodation-summary.json) is keyed by catalogue city code. Eight eligible
// markets use an airport code as their market code, while the summary files the same city under its IATA metropolitan
// code. Looking up by market code alone gave these cities no hotel supply: the default hotel quality and a stay-tier
// cap of 0.
//
// The mapping is explicit and keyed by the registry's stable cityId, never inferred from codes:
// - each cityId is an eligible registry market whose own market code has no summary entry;
// - each summary key is the IATA metropolitan code of that city and exists in the summary;
// - a summary key owned here is never used for another city, even if that city's code collides (Saint-Louis, Senegal
//   is filed under DKR in the registry; DKR in the summary is Dakar).
// Rollback: FARE_MAP_AGODA_CITY_KEYS=off restores the market-code-only lookup.

const SUMMARY_KEY_BY_CITY = Object.freeze({
  'montreal-ca': 'YMQ',        // market YUL
  'beijing-cn': 'BJS',         // market PEK
  'shanghai-cn': 'SHA',        // market PVG (SHA is also the Hongqiao airport alias of this market)
  'washington-d-c-us': 'WAS',  // market DCA
  'reykjavik-is': 'REK',       // market KEF
  'dakar-sn': 'DKR',           // market DSS
  // GV-REC-V2-V50: two more cities filed under their provider city code (the same codes as the fare-identity map).
  // Not mapped: Xi'an (market XIY) is filed under SIA, but that entry has no ratings and 29 reviews across 547 hotels,
  // which would rank Xi'an below the no-data default. Bergamo (BGY) appears only inside Milan's MIL entry.
  'alexandria-eg': 'ALY',      // market HBE
  'medan-id': 'MES'            // market KNO
});
const OWNER_OF_KEY = new Map(Object.entries(SUMMARY_KEY_BY_CITY).map(([cityId, key]) => [key, cityId]));

const enabled = (env = process.env) => String(env.FARE_MAP_AGODA_CITY_KEYS || 'on').toLowerCase() !== 'off';

// Summary key for a row, given its market code. null when the row must not read any summary entry.
function summaryKey(row, marketCode, env = process.env) {
  const code = String(marketCode || '').toUpperCase();
  if (!enabled(env)) return code || null;
  const cityId = row?.unifiedRegistry?.cityId || null;
  if (cityId && SUMMARY_KEY_BY_CITY[cityId]) return SUMMARY_KEY_BY_CITY[cityId];
  const owner = OWNER_OF_KEY.get(code);
  if (owner && owner !== cityId) return null;
  return code || null;
}

module.exports = { SUMMARY_KEY_BY_CITY, summaryKey, enabled };
