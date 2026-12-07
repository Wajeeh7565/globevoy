#!/usr/bin/env node
'use strict';
// GV-REC-V2-V52: review an external destination-corrections file (for example Gemini's) against the current datasets.
// Read-only: it never edits backend/data or the code tables. It reports which corrections are mechanically valid,
// which are stale or invalid, and which need an owner decision (eligibility, admission, group changes).
//
//   node ops/datasets/validate-corrections.cjs <corrections.json> [--out .cache/datasets/review.json]
//
// Corrections file:
//   { "source": "gemini", "preparedAt": "<UTC>", "basedOnCommit": "<sha>",
//     "corrections": [ { "cityId": "lisbon-pt", "field": "timeZone", "from": "Europe/Lisbon", "to": "...",
//                        "evidence": "<url or citation>", "confidence": "high|medium|low" } ],
//     "admissionCandidates": [ { "name": "...", "countryCode": "PT", "airports": ["OPO"], "evidence": "..." } ] }
// Fields: displayName, countryCode, latitude, longitude, timeZone, primaryAirport, airports, fareCityCode, group,
//         groupSubtype, agodaCityId, eligibility (owner decision only).
// "from" must equal the current value (a stale correction is rejected, so concurrent edits are never overwritten).
const fs = require('fs'), path = require('path');

const GROUPS = new Set(['GROUP_1', 'GROUP_2', 'REVIEW_REQUIRED']);
const OWNER_FIELDS = new Set(['eligibility', 'group']);
const IATA = /^[A-Z]{3}$/;
const validZone = z => { try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return typeof z === 'string' && z.includes('/'); } catch (_) { return false; } };
const km = (a, b) => { const r = Math.PI / 180, d = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(d)); };
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function loadCurrent(root) {
  const req = p => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
  const uni = req('backend/data/unified-city-registry-1000.json').records;
  const act = new Map(req('backend/data/verified-city-activation-1000-668t.json').records.map(r => [r.cityId, r]));
  const cat = req('backend/data/global-destination-catalogue.json').destinations;
  const airportCountries = new Map();
  for (const d of cat) for (const a of d.physicalAirportCodes || []) { if (!airportCountries.has(a)) airportCountries.set(a, new Set()); airportCountries.get(a).add(d.countryCode); }
  const { AIRPORT_CORRECTIONS } = require(path.join(root, 'backend/services/domain/routing/airport-corrections.js'));
  const { FARE_CITY_CODES } = require(path.join(root, 'backend/services/domain/fare-map/fare-city-codes.js'));
  const cities = new Map(uni.map(u => [u.cityId, {
    displayName: u.displayName, countryCode: u.countryCode, latitude: u.latitude, longitude: u.longitude, timeZone: u.timeZone ?? null,
    primaryAirport: AIRPORT_CORRECTIONS[u.cityId]?.airport || u.origin?.preferredAirportCode || null,
    airports: u.providers?.travelpayouts?.airportCodes || [], fareCityCode: FARE_CITY_CODES[u.cityId]?.cityCode || null,
    group: u.group ?? null, groupSubtype: u.groupSubtype ?? null, agodaCityId: u.providers?.agoda?.cityId ?? null,
    eligibility: act.get(u.cityId)?.liveRecommendationEligible ?? null }]));
  return { cities, airportCountries };
}

function validate(doc, current) {
  const out = { accepted: [], ownerDecision: [], rejected: [], admissionCandidates: [] };
  const seen = new Set();
  for (const [i, c] of (Array.isArray(doc?.corrections) ? doc.corrections : []).entries()) {
    const id = `${c?.cityId}|${c?.field}`;
    const reject = reason => out.rejected.push({ index: i, cityId: c?.cityId ?? null, field: c?.field ?? null, reason });
    if (seen.has(id)) { reject('duplicate-correction'); continue; }
    seen.add(id);
    const city = current.cities.get(c?.cityId);
    if (!city) { reject('unknown-city-id (new destinations go in admissionCandidates)'); continue; }
    if (!(c.field in city)) { reject('unknown-field'); continue; }
    if (!c.evidence || String(c.evidence).trim().length < 8) { reject('evidence-required'); continue; }
    if (!['high', 'medium', 'low'].includes(c.confidence)) { reject('confidence-required'); continue; }
    if (!same(c.from, city[c.field])) { reject('stale: from does not match the current value'); continue; }
    if (same(c.to, city[c.field])) { reject('no-change'); continue; }
    const v = c.to, notes = [];
    switch (c.field) {
      case 'timeZone': if (!validZone(v)) { reject('invalid-iana-zone'); continue; } break;
      case 'latitude': case 'longitude': {
        const lat = c.field === 'latitude' ? v : city.latitude, lon = c.field === 'longitude' ? v : city.longitude;
        if (!(Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180)) { reject('invalid-coordinate'); continue; }
        const moved = km({ lat: city.latitude, lon: city.longitude }, { lat, lon });
        if (moved > 50) notes.push(`moves the city ${Math.round(moved)} km: check identity`);
        break;
      }
      case 'primaryAirport': case 'fareCityCode':
        if (!IATA.test(String(v))) { reject('invalid-iata'); continue; }
        if (c.field === 'primaryAirport') {
          const countries = current.airportCountries.get(v);
          if (!countries) notes.push('airport not in the destination catalogue');
          else if (!countries.has(city.countryCode)) { reject('airport-in-another-country'); continue; }
        }
        break;
      case 'airports': if (!Array.isArray(v) || !v.length || !v.every(a => IATA.test(a))) { reject('invalid-airport-list'); continue; } break;
      case 'countryCode': if (!/^[A-Z]{2}$/.test(String(v))) { reject('invalid-country'); continue; } notes.push('country change: check identity'); break;
      case 'group': if (!GROUPS.has(v)) { reject('invalid-group'); continue; } break;
      case 'agodaCityId': if (!Number.isInteger(v) || v <= 0) { reject('invalid-agoda-city-id'); continue; } break;
      case 'eligibility': if (typeof v !== 'boolean') { reject('eligibility-must-be-boolean'); continue; } break;
      default: break;
    }
    const row = { index: i, cityId: c.cityId, field: c.field, from: c.from, to: v, confidence: c.confidence, ...(notes.length ? { notes } : {}) };
    if (OWNER_FIELDS.has(c.field) || c.confidence === 'low' || notes.length) out.ownerDecision.push(row); else out.accepted.push(row);
  }
  for (const a of Array.isArray(doc?.admissionCandidates) ? doc.admissionCandidates : [])
    out.admissionCandidates.push({ name: a?.name ?? null, countryCode: a?.countryCode ?? null, airports: a?.airports ?? [], note: 'not applied: admission needs coverage evidence and an owner decision' });
  out.summary = { accepted: out.accepted.length, ownerDecision: out.ownerDecision.length, rejected: out.rejected.length, admissionCandidates: out.admissionCandidates.length };
  return out;
}

module.exports = { validate, loadCurrent };

if (require.main === module) {
  const [file] = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const oi = process.argv.indexOf('--out');
  if (!file) { console.error('usage: validate-corrections.cjs <corrections.json> [--out <file>]'); process.exit(2); }
  const root = path.resolve(__dirname, '../..');
  const report = validate(JSON.parse(fs.readFileSync(file, 'utf8')), loadCurrent(root));
  if (oi > 0) { fs.mkdirSync(path.dirname(process.argv[oi + 1]), { recursive: true }); fs.writeFileSync(process.argv[oi + 1], JSON.stringify(report, null, 1)); }
  console.log(JSON.stringify(report.summary));
  process.exitCode = report.rejected.length ? 1 : 0;
}
