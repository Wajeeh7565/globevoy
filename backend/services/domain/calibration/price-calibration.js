'use strict';
// GV-REC-V2-011: calibration of planning prices against live prices, from verification traffic already happening.
//
// An observation is one leg that came back live: { source, route, bucket, planUsd, liveUsd, at }.
//   source  where the planning price came from: 'fare-map-cached' (Travelpayouts cache), 'ignav-calendar',
//           'serpapi-explore', 'serpapi-deals' ... Sources are never pooled: each has its own bias.
//   route   planner route key (r_YTO_LIS_c), bucket (b_first_c_long), as flight-price-memory records them.
// Model, per source: the log of live/plan, fitted hierarchically (source -> bucket -> route). Each level's mean and
// variance shrink to its parent with strength `priorStrength` pseudo-observations, so a route with 2 observations
// leans on its bucket, and a route with 40 speaks for itself. Observations decay with `halfLifeDays` (prices move).
// Prediction is lognormal: median = plan x exp(mean); p10/p90 and P(live <= limit) from the spread. A source with
// fewer than `minN` observations returns null: no calibration, plan as today (and say so).
//
// Never fitted on Nuitee prices or the Price Index (restricted): observations whose source names them are refused.
const Z90 = 1.2815515655446004;
const RESTRICTED = /nuitee|liteapi|price-?index/i;
const MIN_RATIO = 0.25, MAX_RATIO = 4;

function erf(x) { // Abramowitz-Stegun 7.1.26, |error| < 1.5e-7
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
}
const normCdf = z => 0.5 * (1 + erf(z / Math.SQRT2));

function valid(o) {
  const plan = Number(o?.planUsd), live = Number(o?.liveUsd);
  return o && typeof o.source === 'string' && o.source && !RESTRICTED.test(o.source) && plan > 0 && live > 0;
}

// Weighted mean and variance of log ratios, with an exponential recency weight.
function moments(rows, nowMs, halfLifeDays) {
  let w = 0, s = 0, s2 = 0, n = 0;
  for (const r of rows) {
    const age = Number.isFinite(r.at) ? Math.max(0, (nowMs - r.at) / 86400000) : 0;
    const wt = halfLifeDays > 0 ? Math.pow(0.5, age / halfLifeDays) : 1;
    w += wt; s += wt * r.y; s2 += wt * r.y * r.y; n++;
  }
  if (!w) return { n: 0, w: 0, mean: 0, variance: 0 };
  const mean = s / w;
  return { n, w, mean, variance: Math.max(0, s2 / w - mean * mean) };
}

// Shrink child moments to the parent: k pseudo-observations at the parent's mean and variance.
function shrink(child, parent, k) {
  const w = child.w, total = w + k;
  return { n: child.n, w, mean: (w * child.mean + k * parent.mean) / total, variance: (w * child.variance + k * parent.variance) / total };
}

function fitCalibration(observations, { nowMs = Date.now(), minN = 20, priorStrength = 8, halfLifeDays = 21, minSd = 0.05, defaultSd = 0.35 } = {}) {
  const bySource = new Map(), refused = { restricted: 0, invalid: 0 };
  for (const o of observations || []) {
    if (!valid(o)) { if (o && RESTRICTED.test(String(o.source))) refused.restricted++; else refused.invalid++; continue; }
    const ratio = Math.min(MAX_RATIO, Math.max(MIN_RATIO, Number(o.liveUsd) / Number(o.planUsd)));
    const row = { y: Math.log(ratio), at: Number.isFinite(Number(o.at)) ? Number(o.at) : Date.parse(o.at), bucket: o.bucket || null, route: o.route || null };
    if (!bySource.has(o.source)) bySource.set(o.source, []);
    bySource.get(o.source).push(row);
  }
  const sources = new Map();
  for (const [source, rows] of bySource) {
    const top = moments(rows, nowMs, halfLifeDays);
    // The source level keeps its own mean (shrinking it toward "no bias" would understate live prices), but its
    // spread is blended with a wide default, so a handful of observations cannot claim precision.
    const root = { ...top, variance: (top.w * top.variance + priorStrength * defaultSd * defaultSd) / (top.w + priorStrength) };
    const group = key => { const m = new Map(); for (const r of rows) if (r[key]) { if (!m.has(r[key])) m.set(r[key], []); m.get(r[key]).push(r); } return m; };
    const buckets = new Map([...group('bucket')].map(([k, rs]) => [k, shrink(moments(rs, nowMs, halfLifeDays), root, priorStrength)]));
    const routeRows = group('route'), routes = new Map();
    for (const [k, rs] of routeRows) {
      const b = rs[0].bucket && buckets.get(rs[0].bucket);
      routes.set(k, shrink(moments(rs, nowMs, halfLifeDays), b || root, priorStrength));
    }
    sources.set(source, { n: rows.length, root, buckets, routes });
  }

  function level(source, route, bucket) {
    const s = sources.get(source);
    if (!s || s.n < minN) return null;
    if (route && s.routes.has(route)) return { ...s.routes.get(route), level: 'route' };
    if (bucket && s.buckets.has(bucket)) return { ...s.buckets.get(bucket), level: 'bucket' };
    return { ...s.root, level: 'source' };
  }

  // Distribution of the live price for a planned price. null: not calibrated (plan as before).
  function predict({ source, route, bucket, planUsd }) {
    const plan = Number(planUsd);
    if (!(plan > 0)) return null;
    const l = level(source, route, bucket);
    if (!l) return null;
    const sd = Math.max(minSd, Math.sqrt(l.variance));
    const mu = Math.log(plan) + l.mean;
    const q = z => Math.round(Math.exp(mu + z * sd) * 100) / 100;
    return { source, level: l.level, n: l.n, ratio: Number(Math.exp(l.mean).toFixed(4)), mu, sd,
      p10Usd: q(-Z90), p50Usd: q(0), p90Usd: q(Z90), meanUsd: Math.round(Math.exp(mu + sd * sd / 2) * 100) / 100 };
  }

  function report() {
    return [...sources].map(([source, s]) => ({ source, observations: s.n, calibrated: s.n >= minN,
      ratio: Number(Math.exp(s.root.mean).toFixed(3)), sd: Number(Math.sqrt(s.root.variance).toFixed(3)),
      interval80: [Number(Math.exp(s.root.mean - Z90 * Math.sqrt(s.root.variance)).toFixed(3)), Number(Math.exp(s.root.mean + Z90 * Math.sqrt(s.root.variance)).toFixed(3))],
      buckets: Object.fromEntries([...s.buckets].map(([k, v]) => [k, { n: v.n, ratio: Number(Math.exp(v.mean).toFixed(3)), sd: Number(Math.sqrt(v.variance).toFixed(3)) }])),
      routes: s.routes.size }));
  }

  // Lowest live/plan ratio at any level of any calibrated source (for admissible lower bounds).
  function minRatio() {
    let m = Infinity;
    for (const s of sources.values()) if (s.n >= minN) for (const l of [s.root, ...s.buckets.values(), ...s.routes.values()]) m = Math.min(m, Math.exp(l.mean));
    return Number.isFinite(m) ? m : 1;
  }
  return { predict, report, refused, minRatio, sources: [...sources.keys()], minN };
}

// P(sum of independent lognormal components <= limit), Fenton-Wilkinson: match the sum's mean and variance with
// one lognormal. Components: { mu, sd } (from predict) or a fixed { usd }. Used for the chance constraint
// P(trip total <= 0.9 B) >= alpha and for p(pass) in verification planning.
function sumDistribution(components) {
  let fixed = 0, m = 0, v = 0;
  for (const c of components) {
    if (c && Number.isFinite(c.usd)) { fixed += c.usd; continue; }
    if (!c || !Number.isFinite(c.mu) || !Number.isFinite(c.sd)) return null;
    const mean = Math.exp(c.mu + c.sd * c.sd / 2);
    m += mean; v += (Math.exp(c.sd * c.sd) - 1) * mean * mean;
  }
  if (m === 0) return { fixed, mu: null, sd: 0, meanUsd: fixed };
  const sd2 = Math.log(1 + v / (m * m));
  return { fixed, mu: Math.log(m) - sd2 / 2, sd: Math.sqrt(sd2), meanUsd: fixed + m };
}
function probabilityWithin(components, limitUsd) {
  const d = sumDistribution(components);
  if (!d) return null;
  const room = Number(limitUsd) - d.fixed;
  if (d.mu == null) return room >= 0 ? 1 : 0;
  if (room <= 0) return 0;
  return normCdf((Math.log(room) - d.mu) / Math.max(1e-9, d.sd));
}
// The planning figure at confidence alpha: the alpha-quantile of the sum.
function quantileOfSum(components, alpha) {
  const d = sumDistribution(components);
  if (!d) return null;
  if (d.mu == null) return d.fixed;
  // inverse normal by bisection (alpha in (0,1)); precise enough for planning.
  let lo = -8, hi = 8;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (normCdf(mid) < alpha) lo = mid; else hi = mid; }
  return Math.round((d.fixed + Math.exp(d.mu + d.sd * (lo + hi) / 2)) * 100) / 100;
}

module.exports = { fitCalibration, probabilityWithin, quantileOfSum, sumDistribution, _internal: { normCdf, moments, shrink, RESTRICTED } };
