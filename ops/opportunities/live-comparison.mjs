#!/usr/bin/env node
// Compact live comparison: V28 vs Verification Stage 1 vs Stage 1 + Opportunity Engine.
// PLAN ONLY by default (no network). Executing makes paid provider requests on the given
// targets and requires explicit approval: --execute --approved-by <name> plus hard caps.
//
//   node ops/opportunities/live-comparison.mjs                       print the plan and ceilings
//   GLOBEVOY_ARM_V28=<url> GLOBEVOY_ARM_S1=<url> GLOBEVOY_ARM_S1OE=<url> \
//     node ops/opportunities/live-comparison.mjs --execute --approved-by "<name>" \
//       --max-page-calls 27 --max-sends 520 [--arms v28,s1,s1oe] [--out ~/Downloads/live-comparison.json]
//
// Arms are URLs of traffic-isolated targets (e.g. one isolated function with a version per
// configuration, see docs/recs-v2/OPPORTUNITY_ENGINE_PRODUCTION_PLAN.md). No URL is built in, so
// production cannot be called by accident. Optional GLOBEVOY_ARM_HEADERS='{"x-...":"..."}' for an
// authenticated target (never stored in the output). Each case runs the arms back to back
// (interleaved, matched window); the Shuffle case sends the shown and failed routes back as
// the website does. Stops at the first cap breach or stop rule.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const argv = process.argv.slice(2), arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; }, has = n => argv.includes(n);
// Cases: Codex's four Stage 1 safety cases plus the Opportunity Engine's riskiest ones.
const CASES = [
  { id: 'tor-2000-couple-guest', origin: 'Toronto (YYZ)', budget: 2000, adults: 2, show: 1, why: 'Stage 1 fallback (international single)' },
  { id: 'tor-2250-couple-member', origin: 'Toronto (YYZ)', budget: 2250, adults: 2, show: 3, why: 'Stage 1 rescued inventory' },
  { id: 'tor-2750-solo-member', origin: 'Toronto (YYZ)', budget: 2750, adults: 1, show: 3, why: 'Stage 1 extras under the 20-send cap' },
  { id: 'tor-4000-couple-guest', origin: 'Toronto (YYZ)', budget: 4000, adults: 2, show: 1, why: 'Stage 1 stress loss' },
  { id: 'tor-3500-solo-member', origin: 'Toronto (YYZ)', budget: 3500, adults: 1, show: 3, why: 'OE 3-city send budgeting; Americas coverage' },
  { id: 'lon-3000-solo-member', origin: 'London (LHR)', budget: 3000, adults: 1, show: 3, why: 'OE outside Toronto under the shared budget' },
  { id: 'syd-2000-solo-member', origin: 'Sydney (SYD)', budget: 2000, adults: 1, show: 3, why: 'OE weakest replay case (long-haul)' },
  { id: 'nyc-4000-couple-member', origin: 'New York (JFK)', budget: 4000, adults: 2, show: 3, why: 'OE couple outside Toronto' },
  { id: 'tor-3000-solo-shuffle', origin: 'Toronto (YYZ)', budget: 3000, adults: 1, show: 3, pages: 2, why: 'Shuffle: seen + failed routes echoed' }
];
const ARMS = { v28: 'GLOBEVOY_ARM_V28', s1: 'GLOBEVOY_ARM_S1', s1oe: 'GLOBEVOY_ARM_S1OE' };
const arms = arg('--arms', 'v28,s1,s1oe').split(',').map(s => s.trim()).filter(a => ARMS[a]);
const pageCalls = CASES.reduce((n, c) => n + (c.pages || 1), 0) * arms.length;
const capPerPage = 20; // Stage 1 cap and the recommended FARE_MAP_VERIFICATION_BUDGET; V28 is uncapped (replay max 32)
const plan = { arms, cases: CASES, pageCalls, sendCeiling: { candidateArmsPerPage: capPerPage, v28PerPageReplayMax: 32,
  total: CASES.reduce((n, c) => n + (c.pages || 1), 0) * (arms.filter(a => a !== 'v28').length * capPerPage + (arms.includes('v28') ? 32 : 0)) },
  stopRules: ['shared or hostel room shown', 'private room rejected only for an English label', 'card above the protected 90%', 'date/stay violation',
    'any flight-memory write (learning must be off)', 'provider allowance breach', 'material lead regression vs V28', 'same group shown twice in Shuffle'],
  record: ['cards and roles', 'route, dates, nights', 'exact quoted total and % of entered budget', 'sends per provider (diagnostics.verification.usage)',
    'stopReason', 'catalogue used/version/fallback', 'poolFailedRoutes', 'elapsed ms'] };

if (!has('--execute')) { console.log(JSON.stringify({ mode: 'plan-only', networkCalls: 0, ...plan }, null, 2)); process.exit(0); }
const approvedBy = arg('--approved-by'), maxCalls = Number(arg('--max-page-calls')), maxSends = Number(arg('--max-sends'));
if (!approvedBy || !(maxCalls > 0) || !(maxSends > 0)) { console.error('--execute needs --approved-by, --max-page-calls and --max-sends'); process.exit(2); }
const urls = Object.fromEntries(arms.map(a => [a, process.env[ARMS[a]]]));
if (arms.some(a => !/^https:\/\//.test(urls[a] || ''))) { console.error('Set an https URL for every arm: ' + arms.map(a => ARMS[a]).join(', ')); process.exit(2); }
const headers = { Origin: 'https://globevoy.com', ...(process.env.GLOBEVOY_ARM_HEADERS ? JSON.parse(process.env.GLOBEVOY_ARM_HEADERS) : {}) };
const out = path.resolve(arg('--out', path.join(os.homedir(), 'Downloads', `globevoy-live-comparison-${Date.now()}.json`)));

const sendsOf = d => { const u = d?.diagnostics?.verification?.usage || null; if (u) return (u.ignav?.sends || 0) + (u.nuitee?.sends || 0);
  const g = d?.diagnostics || {}; return (Number(g.ignavCalls) || 0) + (Number(g.nuiteeRequests) || 0); };
async function page(arm, c, seen, failed) {
  const q = new URLSearchParams({ origin: c.origin, budget: String(c.budget), currency: 'CAD', adults: String(c.adults), passengers: String(c.adults), children: '0',
    mode: 'generated-tour', recommendationScope: 'generated-multicity-tour', tripLength: 'auto', adaptiveDuration: 'true', dateMode: 'flexible', flexible: 'true',
    pool: '1', poolShow: String(c.show), seenRoutes: JSON.stringify(seen), ...(failed.length ? { failedRoutes: JSON.stringify(failed) } : {}), gid: `livecmp-${c.id}` });
  const t0 = Date.now(), r = await fetch(urls[arm].replace(/\/?$/, '/') + 'api/generated-tour?' + q, { headers, signal: AbortSignal.timeout(90000) });
  const d = await r.json().catch(() => ({})), g = d.diagnostics || {};
  const trips = [...new Map([d.tour, ...(d.tours || [])].filter(Boolean).map(t => [t.tourId, t])).values()].map(t => ({ role: t.tourRole, route: (t.stops || []).map(s => `${s.cityId} ${s.nights}n`).join(' > '),
    dates: (t.legs || []).map(l => l.departureDate), total: t.displayBudget?.lineItems?.exactTotal ?? t.displayBudget?.tripEstimate ?? null,
    use: t.displayBudget?.lineItems?.exactTotal ? Math.round(1000 * t.displayBudget.lineItems.exactTotal / c.budget) / 10 : null,
    privateRooms: (t.stops || []).every(s => s.hotel?.nuiteeLiveRate?.privateRoom !== false), source: t.selectionSource || null }));
  return { arm, case: c.id, status: r.status, ms: Date.now() - t0, trips, sends: sendsOf(d), stopReason: g.verification?.stopReason || null,
    catalogue: g.opportunityCatalogue ? { used: g.opportunityCatalogue.used, reason: g.opportunityCatalogue.reason || null, version: g.opportunityCatalogue.version || null } : null,
    shownRoutes: d.poolShownRoutes || [], failedRoutes: d.poolFailedRoutes || [] };
}
const results = [], totals = { calls: 0, sends: 0 }; let stopped = null;
outer: for (const c of CASES) for (const arm of arms) {
  const seen = [], failed = [];
  for (let p = 0; p < (c.pages || 1); p++) {
    if (totals.calls >= maxCalls) { stopped = 'max-page-calls'; break outer; }
    if (totals.sends + (arm === 'v28' ? 32 : capPerPage) > maxSends) { stopped = 'max-sends'; break outer; }
    const r = await page(arm, c, seen, failed).catch(e => ({ arm, case: c.id, error: String(e.message || e) }));
    totals.calls++; totals.sends += r.sends || 0; results.push(r);
    seen.push(...(r.shownRoutes || [])); failed.push(...(r.failedRoutes || []).map(x => x.route));
    if (r.trips?.some(t => t.use != null && t.use > 90)) { stopped = 'card-above-protected-budget'; break outer; }
    if (r.trips?.some(t => !t.privateRooms)) { stopped = 'non-private-room-shown'; break outer; }
  }
}
fs.writeFileSync(out, JSON.stringify({ approvedBy, startedAt: new Date().toISOString(), arms, caps: { maxCalls, maxSends }, totals, stopped, results }, null, 2));
console.log(JSON.stringify({ out, totals, stopped }, null, 2));
