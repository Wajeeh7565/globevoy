#!/usr/bin/env node
'use strict';
// GV-REC-V2-V49: compare Nuitee rate-deadline arms from production analytics logs (read-only, offline).
//
//   node ops/nuitee/rate-deadline-experiment.cjs --arm control=<logs.json> --arm treatment=<logs.json> [--out file]
//
// Input files: CloudWatch Logs output (aws logs filter-log-events ... --output json) or an array of messages. Only
// 'gv-verification-invocation' events are read. Output: counts, medians and a verdict; no hotel IDs, names or prices.
// Results are internal evidence for the owner's decision, not for publication.
//
// Verdict rule: the treatment (NUITEE_RATE_DEADLINE=on) is accepted only if it keeps hotel coverage. Faster replies
// never compensate for fewer hotels, fewer usable offers, fewer priced stays or fewer verified itineraries.
const fs = require('fs');

const quantile = (xs, q) => { const a = xs.filter(Number.isFinite).sort((x, y) => x - y); if (!a.length) return null; return a[Math.min(a.length - 1, Math.floor(q * (a.length - 1) + 0.5))]; };
const share = (n, d) => d ? Number((n / d).toFixed(4)) : null;

function eventsFrom(input) {
  const list = Array.isArray(input) ? input : Array.isArray(input?.events) ? input.events : [];
  const out = [];
  for (const e of list) {
    const m = typeof e === 'string' ? e : e?.message;
    if (typeof m !== 'string' || !m.includes('gv-verification-invocation')) continue;
    try { const o = JSON.parse(m.slice(m.indexOf('{'))); if (o.event === 'gv-verification-invocation') out.push(o); } catch (_) { /* not JSON */ }
  }
  return out;
}

function armMetrics(events) {
  const stays = [], nuiteeLatency = [], searchLatency = [];
  let sends = 0, timedOut = 0, http200 = 0, searchesWithVerified = 0, verifiedShown = 0, attempts = 0, attemptsShown = 0;
  for (const ev of events) {
    const v = ev.verification || {}, n = v.usage?.nuitee || {};
    sends += n.sends || 0; timedOut += n.timedOut || 0; http200 += n.http200 || 0;
    verifiedShown += v.verifiedShownCount || 0; if ((v.verifiedShownCount || 0) > 0) searchesWithVerified++;
    if (Number.isFinite(ev.latencyMs)) searchLatency.push(ev.latencyMs);
    for (const a of v.attempts || []) {
      attempts++; if (a.shown) attemptsShown++;
      for (const r of a.providerRequests || []) if (r.provider === 'nuitee' && Number.isFinite(r.latencyMs)) nuiteeLatency.push(r.latencyMs);
      (a.stayOutcomes || []).forEach((outcome, i) => { const s = (a.stayAvailability || [])[i] || {}; stays.push({ outcome, hotels: s.hotels ?? null, offers: s.offers ?? null, usable: s.usable ?? null, providerTimeoutS: s.providerTimeoutS ?? null }); });
    }
  }
  const counted = stays.filter(s => s.hotels != null);
  return {
    searches: events.length, attempts, stays: stays.length,
    nuiteeSends: sends, nuiteeTimedOut: timedOut, timeoutRate: share(timedOut, sends),
    stayTimeouts: stays.filter(s => s.outcome === 'rates-timeout').length, stayTimeoutRate: share(stays.filter(s => s.outcome === 'rates-timeout').length, stays.length),
    staysPriced: stays.filter(s => s.outcome === 'ok').length, staysPricedRate: share(stays.filter(s => s.outcome === 'ok').length, stays.length),
    staysWithCounts: counted.length,
    hotelsPerStay: { p10: quantile(counted.map(s => s.hotels), 0.1), median: quantile(counted.map(s => s.hotels), 0.5) },
    offersPerStay: { median: quantile(counted.map(s => s.offers), 0.5) },
    usablePerStay: { median: quantile(counted.map(s => s.usable), 0.5) },
    zeroHotelStayRate: share(counted.filter(s => s.hotels === 0).length, counted.length),
    providerTimeoutS: [...new Set(stays.map(s => s.providerTimeoutS).filter(x => x != null))].sort(),
    searchesWithVerified, verifiedSearchRate: share(searchesWithVerified, events.length), verifiedShownPerSearch: share(verifiedShown, events.length),
    nuiteeLatencyMs: { p50: quantile(nuiteeLatency, 0.5), p90: quantile(nuiteeLatency, 0.9) },
    searchLatencyMs: { p50: quantile(searchLatency, 0.5), p90: quantile(searchLatency, 0.9) }
  };
}

// Coverage first; latency only matters once coverage holds. Thresholds are deliberately strict.
function verdict(control, treatment, { minStays = 20, minSearches = 8, ratio = 0.95, pp = 0.02 } = {}) {
  const enough = m => m.stays >= minStays && m.searches >= minSearches && m.staysWithCounts >= minStays;
  if (!enough(control) || !enough(treatment)) return { verdict: 'insufficient-evidence', checks: [], note: `each arm needs at least ${minSearches} searches and ${minStays} stays with counts` };
  const ge = (t, c, r = ratio) => c == null || t == null ? false : t >= c * r;
  const checks = [
    ['median hotels per stay', ge(treatment.hotelsPerStay.median, control.hotelsPerStay.median)],
    ['p10 hotels per stay', ge(treatment.hotelsPerStay.p10, control.hotelsPerStay.p10, 0.9)],
    ['median usable offers per stay', ge(treatment.usablePerStay.median, control.usablePerStay.median)],
    ['zero-hotel stays not more frequent', treatment.zeroHotelStayRate <= control.zeroHotelStayRate + pp],
    ['priced stays', treatment.staysPricedRate >= control.staysPricedRate - pp],
    ['searches with a verified itinerary', treatment.verifiedSearchRate >= control.verifiedSearchRate - pp],
    ['verified itineraries per search', ge(treatment.verifiedShownPerSearch, control.verifiedShownPerSearch)],
    ['stay timeouts not more frequent', treatment.stayTimeoutRate <= control.stayTimeoutRate]
  ].map(([name, pass]) => ({ name, pass }));
  const coverageHolds = checks.every(c => c.pass);
  const faster = treatment.nuiteeLatencyMs.p90 != null && control.nuiteeLatencyMs.p90 != null && treatment.nuiteeLatencyMs.p90 < control.nuiteeLatencyMs.p90;
  return { verdict: !coverageHolds ? 'reject-coverage-loss' : faster || treatment.stayTimeoutRate < control.stayTimeoutRate ? 'accept' : 'no-benefit', checks, faster };
}

if (require.main === module) {
  const argv = process.argv.slice(2), arms = {};
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--arm') { const [name, file] = String(argv[++i]).split('='); arms[name] = (arms[name] || []).concat(eventsFrom(JSON.parse(fs.readFileSync(file, 'utf8')))); }
    else if (argv[i] === '--out') out = argv[++i];
  }
  if (!arms.control) { console.error('Usage: --arm control=<logs.json> [--arm treatment=<logs.json>] [--out file]'); process.exit(2); }
  const result = Object.fromEntries(Object.entries(arms).map(([k, v]) => [k, armMetrics(v)]));
  if (arms.treatment) result.decision = verdict(result.control, result.treatment);
  if (out) fs.writeFileSync(out, JSON.stringify(result, null, 1));
  console.log(JSON.stringify(result, null, 1));
}

module.exports = { eventsFrom, armMetrics, verdict, quantile };
