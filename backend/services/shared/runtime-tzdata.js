'use strict';
// GV-REC-V2-V51: which time-zone rules this runtime applies, and whether they predate a known rule change.
//
// Node computes local wall times from its bundled ICU time-zone data (process.versions.tz, for example '2026a').
// IANA releases 2026b-2026e moved four Canadian zones to permanent time. A runtime older than the release that
// introduced a change computes the old offset for instants after it, so its local times are an hour off there.
// Provider UTC instants are never affected; only the wall time derived from them.
//
// ZONE_RULE_CHANGES lists the changes this code knows about. A change applies to instants from `fromUtc`, the point at
// which IANA's data begins to differ from the earlier release (tzdata models each change at 2026-11-01 02:00 local).

const ZONE_RULE_CHANGES = Object.freeze({
  'America/Vancouver': { release: '2026b', fromUtc: '2026-11-01T09:00:00Z', offsetMinutes: -420, note: 'British Columbia permanent -07' },
  'America/Edmonton': { release: '2026c', fromUtc: '2026-11-01T08:00:00Z', offsetMinutes: -360, note: 'Alberta permanent -06' },
  'America/Inuvik': { release: '2026d', fromUtc: '2026-11-01T08:00:00Z', offsetMinutes: -360, note: 'Northwest Territories permanent -06' },
  'America/Winnipeg': { release: '2026e', fromUtc: '2026-11-01T07:00:00Z', offsetMinutes: -300, note: 'Manitoba permanent -05' }
});
const LATEST_KNOWN_RELEASE = '2026e';

// tzdata release names compare as strings ('2026a' < '2026e' < '2027a').
const runtimeRelease = (versions = process.versions) => (versions && typeof versions.tz === 'string' && /^\d{4}[a-z]$/.test(versions.tz)) ? versions.tz : null;

// Safe start-up summary: versions only, nothing from the environment.
function runtimeInfo(versions = process.versions) {
  const tz = runtimeRelease(versions);
  const outdatedZones = Object.entries(ZONE_RULE_CHANGES).filter(([, c]) => !tz || tz < c.release).map(([zone]) => zone);
  return { node: versions?.node || null, icu: versions?.icu || null, tzdata: tz, tzdataCurrent: !!tz && tz >= LATEST_KNOWN_RELEASE, outdatedZones };
}

// True when this runtime's wall time for `zone` at `utcMs` predates a known rule change (so it is one hour off).
function outdatedFor(zone, utcMs, versions = process.versions) {
  const c = ZONE_RULE_CHANGES[zone];
  if (!c || !Number.isFinite(utcMs) || utcMs < Date.parse(c.fromUtc)) return false;
  const tz = runtimeRelease(versions);
  return !tz || tz < c.release;
}

module.exports = { ZONE_RULE_CHANGES, LATEST_KNOWN_RELEASE, runtimeRelease, runtimeInfo, outdatedFor };
