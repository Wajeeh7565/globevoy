#!/usr/bin/env node
'use strict';
// Fee-evidence diagnostic: at most 2 Nuitee rates POSTs (Las Vegas, Dallas; the validated
// couple card's stays), 0 Ignav, 0 retries, no prebook or booking. Approval-gated
// (GV_NUITEE_FEE_DIAGNOSTIC=approved). Uses the repository request constructor and the live
// recommendation offer chooser, with the fee-evidence switch off and on. Prints only counts,
// categories, fee descriptions and amounts; no credentials, payloads or offer identifiers.
//   GV_NUITEE_FEE_DIAGNOSTIC=approved NUITEE_SECRET_ID=<arn> node ops/opportunities/pilot/fee-evidence-diagnostic.cjs
const n = require('../../../backend/services/providers/stays/nuitee/nuitee-hotel-708c');
const live = require('../../../backend/services/domain/live-fares/nuitee-live-stays')._internal;
const CASES = [
  { city: 'Las Vegas', country: 'US', checkin: '2026-12-14', checkout: '2026-12-17' },
  { city: 'Dallas', country: 'US', checkin: '2026-12-17', checkout: '2026-12-21' }
];
let sends = 0;
(async () => {
  if (process.env.GV_NUITEE_FEE_DIAGNOSTIC !== 'approved') { console.log(JSON.stringify({ sends, outcome: 'approval-gate-closed' })); return; }
  const key = await n.getApiKey(process.env, {});
  if (n._internal.keyMode(key) !== 'production') { console.log(JSON.stringify({ sends, outcome: 'production-mode-key-required' })); return; }
  const out = [];
  for (const c of CASES) {
    const body = n._internal.searchBody({ city: c.city }, { adults: 2, rooms: 1, currency: 'CAD', guestNationality: 'CA' },
      { checkin: c.checkin, checkout: c.checkout }, c.country, process.env);
    body.limit = 20; body.maxRatesPerHotel = 1;
    const result = await n.postJson(n.RATE_URL, body, key, { timeoutMs: 12000, fetch: (url, init) => {
      if (url !== n.RATE_URL || sends >= CASES.length) throw new Error('diagnostic-send-blocked');
      sends++; return fetch(url, { ...init, redirect: 'error' });
    } });
    if (result.rateFailure) { out.push({ city: c.city, httpStatus: result.status, category: result.rateFailure.category }); continue; }
    const rates = (result.payload.data || []).flatMap(h => (h.roomTypes || []).flatMap(rt => rt.rates || []));
    const stated = rates.filter(r => Array.isArray(r?.retailRate?.taxesAndFees) && r.retailRate.taxesAndFees.every(f => typeof f?.included === 'boolean'));
    const excluded = rates.flatMap(r => (r?.retailRate?.taxesAndFees || []).filter(f => f?.included === false));
    const descriptions = {};
    for (const f of excluded) { const d = String(f.description || 'unlabelled').slice(0, 40); descriptions[d] = (descriptions[d] || 0) + 1; }
    const choose = env => { const feeRejections = {}; const pool = live.chooseOffer(result.payload, 'CAD', { env, roomCount: 1, requirePrivateRoom: true, roomRejections: {}, occupancies: body.occupancies, feeRejections, all: true }) || [];
      const best = pool.length ? pool.slice().sort((a, b) => a.effectiveAmount - b.effectiveAmount)[0] : null;
      return { offers: pool.length, cheapestCad: best ? best.effectiveAmount : null, cheapestPayAtHotelCad: best?.payAtHotel?.amount ?? 0, feeRejections }; };
    out.push({ city: c.city, httpStatus: result.status, elapsedMs: result.latencyMs, rates: rates.length, ratesWithFeesStated: stated.length,
      excludedFeeEntries: excluded.length, excludedFeeDescriptions: descriptions, guardOff: choose({}), guardOn: choose({ NUITEE_REQUIRE_FEE_EVIDENCE: 'on' }) });
  }
  console.log(JSON.stringify({ sends, results: out }, null, 2));
})().catch(e => { console.log(JSON.stringify({ sends, outcome: sends ? 'transport-failure' : 'preflight-failure', code: e?.code || null })); process.exitCode = 1; });
