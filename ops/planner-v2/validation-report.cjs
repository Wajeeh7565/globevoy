#!/usr/bin/env node
'use strict';
// GV-REC-V2-V45 controlled validation report. Reads CloudWatch events already written by the searches (no provider
// request, no AWS call) and prints, per search: candidates and shapes, the verification order and live slots, calendar
// use, planned vs live prices, check outcomes and reasons, displayed trips, budget use, latency per provider, and
// provider requests with estimated cost. Optionally compares with a baseline report (V44) and the FIX-3 offline replay.
//
//   aws logs filter-log-events --log-group-name /aws/lambda/globevoy-recommendations --start-time <ms> --end-time <ms> \
//     --output json > .cache/v45-validation-logs.json
//   node ops/planner-v2/validation-report.cjs --logs .cache/v45-validation-logs.json --budgets 1500,2500,3000 \
//     [--baseline .cache/v44-report.json] [--json .cache/v45-report.json]
//
// Output is internal: it contains live hotel totals from Nuitee, so hotel accuracy is reported only as planned and live
// totals for our own calibration, never as a Nuitee-relative percentage for publication. No user identifier is printed.
const fs = require('fs');

const IGNAV_USD_PER_REQUEST = 0.002;

function parseEvents(dump) {
  const events = Array.isArray(dump) ? dump : dump.events || [];
  const byRequest = new Map();
  const req = id => { if (!byRequest.has(id)) byRequest.set(id, { id, logs: [], durationMs: null, firstTs: null }); return byRequest.get(id); };
  for (const e of events) {
    const m = String(e.message || '');
    const rep = /^REPORT RequestId: (\S+)\s+Duration: ([\d.]+) ms/.exec(m);
    if (rep) { req(rep[1]).durationMs = Number(rep[2]); continue; }
    const head = /^\S+\t(\S+)\t\S+\t/.exec(m) || /^\S+\s+([0-9a-f-]{36})\s+\S+\s+/.exec(m);
    const i = m.indexOf('{');
    if (!head || i < 0) continue;
    let o; try { o = JSON.parse(m.slice(i)); } catch (_) { continue; }
    const r = req(head[1]); r.logs.push(o); if (r.firstTs == null) r.firstTs = e.timestamp ?? null;
  }
  return [...byRequest.values()];
}

const find = (r, pred) => r.logs.find(pred) || null;
const median = xs => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const round = (x, d = 0) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);
const cityCount = route => String(route || '').split('>').filter(Boolean).length;

// One report row per search that logged a planner-v2 summary.
function searchReport(r, budgetCad) {
  const v2 = find(r, o => o.component === 'planner-v2');
  if (!v2) return null;
  const live = find(r, o => o.component === 'planner-v2-live') || {};
  const inv = find(r, o => o.event === 'gv-verification-invocation') || {};
  const ver = inv.verification || {};
  const attempts = ver.attempts || [];
  // CAD per USD from the displayed trips (live total in CAD minor units and in USD).
  const rates = (live.displayed || []).map(d => { const v = (live.verified || []).find(x => x.route === d.route && x.liveTotalMinor);
    return v && d.liveUsd ? v.liveTotalMinor / 100 / d.liveUsd : null; }).filter(Number.isFinite);
  const cadPerUsd = median(rates);
  const toUsd = minor => (Number.isFinite(minor) && cadPerUsd ? minor / 100 / cadPerUsd : null);

  const shapes = {}; let generated = 0, feasible = 0;
  for (const [n, s] of Object.entries(v2.shapes || {})) { shapes[n] = { found: s.found, fits: s.fits, cheapestUsd: s.cheapestUsd }; generated += s.found || 0; feasible += s.fits || 0; }
  const slots = live.v2Slots ?? null;
  const v2Verified = (live.verified || []).filter(x => x.engine === 'planner-v2').sort((a, b) => (a.v2Rank || 99) - (b.v2Rank || 99));

  const checks = attempts.map(a => {
    const route = (a.cities || []).join('>');
    const v = (live.verified || []).find(x => x.route === route) || {};
    const reqs = a.providerRequests || [];
    const liveFlightsUsd = toUsd(a.live?.confirmedFlightMinor), liveTotalUsd = toUsd(v.liveTotalMinor);
    return { attempt: a.attempt, route, cities: (a.cities || []).length, engine: v.engine || null, v2Rank: v.v2Rank ?? null, reason: a.reason, stage: a.stage,
      startedMs: a.timing?.startedMs ?? null, elapsedMs: a.timing?.elapsedMs ?? null, flightsMs: a.timing?.flightsMs ?? null,
      planned: { flightsUsd: a.planned?.flightsUsd ?? null, hotelsUsd: a.planned?.hotelsUsd ?? null, totalUsd: a.planned?.totalUsd ?? null },
      live: { flightsUsd: round(liveFlightsUsd), hotelsUsd: round(liveTotalUsd != null && liveFlightsUsd != null ? liveTotalUsd - liveFlightsUsd : null), totalUsd: round(liveTotalUsd) },
      flightRatio: liveFlightsUsd && a.planned?.flightsUsd ? round(liveFlightsUsd / a.planned.flightsUsd, 2) : null,
      hotelRatio: liveTotalUsd && liveFlightsUsd != null && a.planned?.hotelsUsd ? round((liveTotalUsd - liveFlightsUsd) / a.planned.hotelsUsd, 2) : null,
      sends: a.sends || null,
      // GV-SERPAPI-V2: the price source of each planned leg (from the planner-v2 summary), to measure live/plan by source.
      legSources: ((v2?.planned || []).find(p => p.route === route) || {}).sources || null,
      requests: reqs.map(q => ({ provider: q.provider, outcome: q.outcome, status: q.status ?? null, startedMs: q.startedMs, latencyMs: q.latencyMs })) };
  });
  const reqs = checks.flatMap(c => c.requests);
  const per = p => { const xs = reqs.filter(q => q.provider === p);
    return { requests: xs.length, ok: xs.filter(q => q.outcome === 'response' && q.status === 200).length,
      timedOut: xs.filter(q => /time/i.test(q.outcome || '')).length, cancelled: xs.filter(q => /cancel/i.test(q.outcome || '')).length,
      medianMs: round(median(xs.filter(q => q.outcome === 'response').map(q => q.latencyMs))), maxMs: round(Math.max(0, ...xs.filter(q => q.outcome === 'response').map(q => q.latencyMs))) }; };
  const usage = ver.usage || {};
  const ignavSends = usage.ignav?.sends ?? null;
  const displayed = (live.displayed || []).map(d => ({ route: d.route, role: d.role, engine: d.engine, liveUsd: d.liveUsd, cities: cityCount(d.route) }));
  return {
    request: r.id.slice(0, 8), algorithmVersion: inv.algorithmVersion || null, budgetBand: inv.inputs?.tripBudgetBand || null, budgetCad: budgetCad ?? null,
    candidates: { generated, feasible, shapes, ranked: v2.ranked, toVerify: v2.toVerify },
    verification: { model: v2.verification?.model || 'sequential (pre-FIX-3)', plannedSends: v2.verification?.sends ?? null,
      order: (v2.planned || []).map(p => ({ route: p.route, cities: cityCount(p.route), pWithinLimit: p.pWithinLimit, planningUsd: round(p.planningUsd), score: round(p.rankingScore, 3), sources: p.sources || null })),
      v2Slots: slots, slotRoutes: v2Verified.slice(0, slots || 0).map(x => ({ route: x.route, cities: cityCount(x.route), outcome: x.outcome })),
      multiCityInSlots: v2Verified.slice(0, slots || 0).filter(x => cityCount(x.route) > 1).length },
    calendar: { cells: v2.fareBook?.calendar ?? null, cached: v2.fareBook?.cached ?? null, serpapi: v2.fareBook?.serpapi ?? null, serpapiWait: v2.serpapi || null },
    checks, outcomes: checks.reduce((m, c) => { m[c.reason || 'unknown'] = (m[c.reason || 'unknown'] || 0) + 1; return m; }, {}),
    passRate: checks.length ? round(checks.filter(c => c.reason === 'ok').length / checks.length, 2) : null,
    timeLimit: checks.filter(c => /time-limit|deadline/.test(c.reason || '')).length,
    displayed, budgetUse: budgetCad && cadPerUsd ? displayed.map(d => ({ route: d.route, share: round(d.liveUsd * cadPerUsd / budgetCad, 2) })) : null,
    latency: { totalMs: inv.latencyMs ?? null, lambdaMs: round(r.durationMs), v2PlannerMs: v2.ms ?? null, verificationMs: ver.elapsedMs ?? null, stopReason: ver.stopReason || null,
      ignav: per('ignav'), nuitee: per('nuitee') },
    providers: { ignav: { sends: ignavSends, http200: usage.ignav?.http200 ?? null, timedOut: usage.ignav?.timedOut ?? null, cancelled: usage.ignav?.cancelled ?? null,
      sharedCacheHits: usage.ignav?.cache?.shared ?? null, estimatedUsd: Number.isFinite(ignavSends) ? round(ignavSends * IGNAV_USD_PER_REQUEST, 3) : null },
      nuitee: { sends: usage.nuitee?.sends ?? null, http200: usage.nuitee?.http200 ?? null, timedOut: usage.nuitee?.timedOut ?? null, cancelled: usage.nuitee?.cancelled ?? null },
      maxSends: ver.maxSends ?? null },
    cadPerUsd: round(cadPerUsd, 4)
  };
}

function report(dump, { budgets = [] } = {}) {
  const searches = parseEvents(dump).filter(r => r.logs.some(o => o.component === 'planner-v2')).sort((a, b) => (a.firstTs || 0) - (b.firstTs || 0));
  return searches.map((r, i) => searchReport(r, budgets[i]));
}

// Totals used to judge the provisional 0.9 completion factor against a baseline.
function totals(rows) {
  const checks = rows.flatMap(r => r.checks);
  return { searches: rows.length, checks: checks.length, ok: checks.filter(c => c.reason === 'ok').length,
    timeLimit: rows.reduce((s, r) => s + r.timeLimit, 0), multiCityChecks: checks.filter(c => c.cities > 1).length,
    multiCityOk: checks.filter(c => c.cities > 1 && c.reason === 'ok').length,
    multiCityInSlots: rows.reduce((s, r) => s + r.verification.multiCityInSlots, 0), slots: rows.reduce((s, r) => s + (r.verification.v2Slots || 0), 0),
    ignavSends: rows.reduce((s, r) => s + (r.providers.ignav.sends || 0), 0), nuiteeSends: rows.reduce((s, r) => s + (r.providers.nuitee.sends || 0), 0),
    nuiteeTimedOut: rows.reduce((s, r) => s + (r.latency.nuitee.timedOut || 0), 0),
    medianTotalMs: median(rows.map(r => r.latency.totalMs)) };
}

function markdown(rows, baseline) {
  const out = [];
  for (const r of rows) {
    out.push(`## ${r.budgetCad ? 'C$' + r.budgetCad.toLocaleString('en-CA') : r.budgetBand} (request ${r.request}, ${r.algorithmVersion})`);
    out.push(`- Candidates: ${r.candidates.generated} generated, ${r.candidates.feasible} within the limit; by cities ${Object.entries(r.candidates.shapes).map(([n, s]) => `${n}: ${s.fits}/${s.found}`).join(', ')}; ranked ${r.candidates.ranked}, to verify ${r.candidates.toVerify}`);
    out.push(`- Order (${r.verification.model}, ${r.verification.plannedSends ?? '?'} planned sends): ${r.verification.order.map(o => `${o.route} (p ${o.pWithinLimit}, ${o.score})`).join(' > ')}`);
    out.push(`- Live slots (${r.verification.v2Slots}): ${r.verification.slotRoutes.map(s => `${s.route} ${s.outcome}`).join('; ') || 'none'}; multi-city in slots ${r.verification.multiCityInSlots}`);
    out.push(`- Calendar cells ${r.calendar.cells}, cached fares ${r.calendar.cached}, SerpApi ${r.calendar.serpapi}`);
    out.push('', '| # | Trip | Engine | Outcome | Start / elapsed ms | Flights planned → live US$ | Hotels planned → live US$ (internal) |', '|---|---|---|---|---|---|---|');
    for (const c of r.checks) out.push(`| ${c.attempt} | ${c.route} | ${c.engine || '-'}${c.v2Rank ? ' #' + c.v2Rank : ''} | ${c.reason} | ${c.startedMs} / ${c.elapsedMs} | ${c.planned.flightsUsd} → ${c.live.flightsUsd ?? '-'} | ${c.planned.hotelsUsd} → ${c.live.hotelsUsd ?? '-'} |`);
    out.push('', `- Displayed: ${r.displayed.map(d => `${d.route} (${d.engine}, US$${d.liveUsd})`).join('; ') || 'none'}; budget use ${r.budgetUse ? r.budgetUse.map(b => b.share).join(', ') : 'n/a'}`);
    out.push(`- Latency: total ${r.latency.totalMs} ms (verification ${r.latency.verificationMs}, ${r.latency.stopReason}); V2 planner ${r.latency.v2PlannerMs} ms; Ignav median ${r.latency.ignav.medianMs} / max ${r.latency.ignav.maxMs} ms; Nuitee median ${r.latency.nuitee.medianMs} / max ${r.latency.nuitee.maxMs} ms`);
    out.push(`- Requests: Ignav ${r.providers.ignav.sends} (≈ US$${r.providers.ignav.estimatedUsd}), Nuitee ${r.providers.nuitee.sends} (${r.providers.nuitee.http200} ok, ${r.providers.nuitee.cancelled} cancelled, ${r.latency.nuitee.timedOut} timed out); send cap ${r.providers.maxSends}`, '');
  }
  const t = totals(rows);
  out.push('## Totals', '```', JSON.stringify(t, null, 1), '```');
  if (baseline) { const b = totals(baseline); out.push('## Baseline totals', '```', JSON.stringify(b, null, 1), '```');
    out.push(`Judgement inputs for the 0.9 factor: multi-city in slots ${b.multiCityInSlots}/${b.slots} -> ${t.multiCityInSlots}/${t.slots}; time-limit checks ${b.timeLimit} -> ${t.timeLimit}; Nuitee timeouts ${b.nuiteeTimedOut} -> ${t.nuiteeTimedOut}; Ignav sends per search ${round(b.ignavSends / Math.max(1, b.searches), 1)} -> ${round(t.ignavSends / Math.max(1, t.searches), 1)}.`); }
  return out.join('\n');
}

if (require.main === module) {
  const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  if (!arg('--logs')) { console.error('usage: validation-report.cjs --logs <filter-log-events.json> [--budgets 1500,2500,3000] [--baseline report.json] [--json out.json]'); process.exit(2); }
  const rows = report(JSON.parse(fs.readFileSync(arg('--logs'), 'utf8')), { budgets: (arg('--budgets') || '').split(',').filter(Boolean).map(Number) });
  const baseline = arg('--baseline') ? JSON.parse(fs.readFileSync(arg('--baseline'), 'utf8')) : null;
  if (arg('--json')) fs.writeFileSync(arg('--json'), JSON.stringify(rows, null, 1));
  console.log(markdown(rows, baseline));
}

module.exports = { parseEvents, searchReport, report, totals, markdown };
