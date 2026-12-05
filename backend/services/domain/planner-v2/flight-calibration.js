'use strict';
// GV-REC-V2 hands-on fix (3 December 2026): a basic flight calibration from a setting, until a fitted calibration
// (calibration/price-calibration.js, fed by flight-price-memory observations) is loaded at run time.
//
// Why: in the first hands-on session the live flights the existing check confirmed were 1.3-2.1x the planned flight
// cost (median 1.75x, 9 checks, both engines), in line with GV-FLIGHT-MEM-002's 84 live-verified route-dates
// (median 1.89x the cached fare, Nov 28-29). Planning on the raw cached fare makes V2 choose trips that then fail the
// live check.
//
// PLANNER_V2_FLIGHT_CALIBRATION = "<source>:<ratio>[:<sd>],..."   e.g. "travelpayouts-cached:1.89:0.35"
//   source  a fare-book source: travelpayouts-cached, ignav-calendar, serpapi-explore, serpapi-deals
//   ratio   expected live / planned price (0.5-4); the planned median becomes plan x ratio
//   sd      log-scale spread of that ratio (0.05-1, default 0.35)
// Unset, empty or invalid: no calibration (V2 plans exactly as before). Sources not listed stay uncalibrated.
// Restricted sources (Nuitee, LiteAPI, the Price Index) are refused: this calibrates flights only.
// GV-REC-V2-DATEPASS: travelpayouts-date-pass (Travelpayouts month-matrix rows) is the same provider cache as
// travelpayouts-cached, so it inherits that row unless the setting lists it on its own. Planning it uncalibrated would
// make Travelpayouts fares look cheaper only because they came through the date pass.
const RESTRICTED = /nuitee|liteapi|price-?index/i;
const INHERITS = { 'travelpayouts-date-pass': 'travelpayouts-cached' };

function parse(text) {
  const out = new Map();
  for (const part of String(text || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const m = /^([a-z][a-z0-9-]{1,40}):(\d+(?:\.\d+)?)(?::(\d+(?:\.\d+)?))?$/.exec(part);
    if (!m || RESTRICTED.test(m[1])) return null;
    const ratio = Number(m[2]), sd = m[3] == null ? 0.35 : Number(m[3]);
    if (!(ratio >= 0.5 && ratio <= 4) || !(sd >= 0.05 && sd <= 1)) return null;
    out.set(m[1], { ratio, sd });
  }
  return out.size ? out : null;
}

// The calibration interface planner-instance expects: predict({ source, planUsd }) -> { mu, sd } | null, minRatio().
function fromSetting(text) {
  const table = parse(text);
  if (!table) return null;
  return {
    kind: 'setting',
    sources: Object.fromEntries(table),
    predict({ source, planUsd }) {
      const s = String(source || ''), row = table.get(s) || (INHERITS[s] ? table.get(INHERITS[s]) : null);
      const plan = Number(planUsd);
      if (!row || !(plan > 0)) return null;
      return { mu: Math.log(plan * row.ratio), sd: row.sd };
    },
    minRatio() { return Math.min(...[...table.values()].map(r => r.ratio)); }
  };
}

// GV-SERPAPI-V2: provisional priors for SerpApi rows. A SerpApi row is half of a Google round-trip price, which is
// probably below the live one-way fare, so it is never planned uncalibrated. These ratios are hypotheses, not
// measurements: the wide spread (sd 0.4) keeps the planner's confidence low until team searches measure the planned
// SerpApi legs against Ignav live prices on the same legs (ops/planner-v2/validation-report.cjs). A source listed in
// PLANNER_V2_FLIGHT_CALIBRATION, or calibrated by a fitted model, always wins over these.
const PROVISIONAL = Object.freeze({ 'serpapi-explore': { ratio: 1.3, sd: 0.4 }, 'serpapi-deals': { ratio: 1.3, sd: 0.4 } });

// Adds the provisional priors to a calibration (or creates one with only them). Sources the calibration already
// predicts are untouched; other sources stay exactly as they were (uncalibrated if they were).
function withProvisional(calibration, table = PROVISIONAL) {
  const extra = Object.entries(table).filter(([s]) => !(calibration?.kind === 'setting' && calibration.sources?.[s]));
  if (!extra.length) return calibration;
  const prov = new Map(extra);
  return {
    ...(calibration || { kind: 'setting', sources: {} }),
    provisional: Object.fromEntries(prov),
    predict(args) {
      const own = calibration?.predict ? calibration.predict(args) : null;
      if (own) return own;
      const row = prov.get(String(args?.source || '')), plan = Number(args?.planUsd);
      return row && plan > 0 ? { mu: Math.log(plan * row.ratio), sd: row.sd } : null;
    },
    minRatio() {
      const base = calibration?.minRatio ? calibration.minRatio() : Infinity;
      return Math.min(base, ...[...prov.values()].map(r => r.ratio));
    }
  };
}

module.exports = { fromSetting, parse, withProvisional, PROVISIONAL };
