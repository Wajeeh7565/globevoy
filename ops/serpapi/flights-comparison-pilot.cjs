#!/usr/bin/env node
'use strict';
// GV-V54 task D: bounded SerpApi Google Flights comparison pilot. Offline evaluation only: nothing here is used by
// recommendations, and SERPAPI_* settings stay unset in production.
//
//   node ops/serpapi/flights-comparison-pilot.cjs                      plan: lists the 24 searches, sends nothing
//   SERPAPI_PILOT=on SERPAPI_API_KEY=... node ops/serpapi/flights-comparison-pilot.cjs --run --approved-by <name>
//   or --secret globevoy/production/serpapi instead of SERPAPI_API_KEY (Secrets Manager JSON { apiKey }; read with the
//   caller's AWS credentials, held in memory only). --account only reads the free Account API (no search).
//
// - 12 one-way legs from the V53 production logs (6 that failed the travel-burden guard after live flights, 6 shown),
//   each on 2 dates: 24 searches, the hard cap. Identical requests within an hour are served from SerpApi's cache free.
// - Before sending, the free Account API must report at least 24 searches left this month; otherwise it stops.
// - Sequential, one attempt each, no retries. The key is read from the environment and never printed or written.
// - Output (.cache/serpapi-pilot/results.json) keeps derived fields only: per itinerary the duration, number of
//   stops, layover minutes and overnight flags, local departure/arrival times, airlines, flight numbers and price.
// - Secret handling (GV-V54 review): the Secrets Manager value is parsed by parseSecret, which fails with a fixed
//   message (Node 24's JSON.parse error quotes the input, so a bare-string secret would otherwise be printed). Errors
//   are printed through safeMessage: only messages this script wrote, else the error name. --account and --run refuse
//   before any request when no key is available.
const fs = require('fs'), path = require('path');
const LEGS = [
  ['PRG', 'LIS', 'burden'], ['HKT', 'DPS', 'burden'], ['PRG', 'RMO', 'burden'], ['LIS', 'VNO', 'burden'], ['RAK', 'WAW', 'burden'], ['LIS', 'RMO', 'burden'],
  ['YYZ', 'MEX', 'shown'], ['YYZ', 'YHZ', 'shown'], ['YYZ', 'KIN', 'shown'], ['YYZ', 'RAK', 'shown'], ['YYZ', 'CUN', 'shown'], ['YYZ', 'LIS', 'shown']
];
const DATES = ['2027-01-20', '2027-02-17'];
const CAP = 24;
const argv = process.argv.slice(2), has = n => argv.includes(n), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const searches = LEGS.flatMap(([from, to, group]) => DATES.map(date => ({ from, to, group, date })));
if (searches.length > CAP) throw Error('More searches than the cap');
const out = path.resolve(__dirname, '../../.cache/serpapi-pilot');

function params(s, key) {
  return new URLSearchParams({ engine: 'google_flights', type: '2', departure_id: s.from, arrival_id: s.to, outbound_date: s.date,
    adults: '1', currency: 'USD', hl: 'en', gl: 'ca', api_key: key });
}
function derive(body) {
  const list = [...(body.best_flights || []), ...(body.other_flights || [])];
  return list.slice(0, 10).map(it => ({
    totalDurationMin: it.total_duration ?? null,
    stops: Array.isArray(it.layovers) ? it.layovers.length : 0,
    layovers: (it.layovers || []).map(l => ({ airport: l.id || null, minutes: l.duration ?? null, overnight: l.overnight === true })),
    departureLocal: it.flights?.[0]?.departure_airport?.time || null,
    arrivalLocal: it.flights?.at(-1)?.arrival_airport?.time || null,
    airlines: [...new Set((it.flights || []).map(f => f.airline).filter(Boolean))],
    flightNumbers: (it.flights || []).map(f => f.flight_number).filter(Boolean),
    priceUsd: it.price ?? null
  }));
}

// Messages written by this script carry no secret material; anything else is reduced to its error name.
class PilotError extends Error {}
function safeMessage(e) { return e instanceof PilotError ? e.message : String(e?.name || 'Error'); }
// Secrets Manager value -> API key. Never echoes the value: a parse failure or a wrong shape gives a fixed message.
const SECRET_SHAPE = 'The SerpApi secret must be a JSON object with a non-empty string "apiKey"; the value was not printed.';
function parseSecret(secretString) {
  let v;
  try { v = JSON.parse(secretString); } catch (_) { throw new PilotError(SECRET_SHAPE); }
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.apiKey !== 'string' || !v.apiKey.trim()) throw new PilotError(SECRET_SHAPE);
  return v.apiKey;
}

async function main() {
  if (!has('--run') && !has('--account')) {
    console.log(JSON.stringify({ mode: 'plan', searches: searches.length, cap: CAP, legs: LEGS.length, dates: DATES }, null, 1));
    return;
  }
  let key = process.env.SERPAPI_API_KEY;
  if (opt('--secret')) {
    const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
    let secretString;
    try { secretString = (await new SecretsManagerClient({ region: 'us-east-2', maxAttempts: 1 }).send(new GetSecretValueCommand({ SecretId: opt('--secret') }))).SecretString; }
    catch (e) { throw new PilotError('Could not read the SerpApi secret (' + safeMessage(e) + ').'); }
    key = parseSecret(secretString);
  }
  if ((has('--account') || has('--run')) && (typeof key !== 'string' || !key.trim()))
    throw new PilotError('No SerpApi key: set SERPAPI_API_KEY or pass --secret <id>; nothing was sent.');
  if (has('--account')) {
    const acct = await (await fetch('https://serpapi.com/account.json?' + new URLSearchParams({ api_key: key }))).json();
    console.log(JSON.stringify({ plan: acct.plan_name || acct.plan_id || null, searchesPerMonth: acct.searches_per_month ?? null, planSearchesLeft: acct.plan_searches_left ?? null,
      extraCredits: acct.extra_credits ?? null, totalSearchesLeft: acct.total_searches_left ?? null, thisMonthUsage: acct.this_month_usage ?? null, perHour: acct.account_rate_limit_per_hour ?? null, error: acct.error ? String(acct.error).slice(0, 80) : null }));
    return;
  }
  if (process.env.SERPAPI_PILOT !== 'on' || !key || !opt('--approved-by')) throw new PilotError('Needs SERPAPI_PILOT=on, a key (SERPAPI_API_KEY or --secret) and --approved-by.');
  const acct = await (await fetch('https://serpapi.com/account.json?' + new URLSearchParams({ api_key: key }))).json();
  const left = Number(acct.total_searches_left ?? acct.plan_searches_left);
  console.log(JSON.stringify({ plan: acct.plan_name || acct.plan_id || null, searchesLeft: left, perHour: acct.account_rate_limit_per_hour ?? null }));
  if (!(left >= CAP)) throw new PilotError('Fewer than ' + CAP + ' searches left; stopping before any search.');
  fs.mkdirSync(out, { recursive: true });
  const results = [];
  for (const s of searches) {
    const t0 = Date.now(); let row = { ...s };
    try {
      const r = await fetch('https://serpapi.com/search.json?' + params(s, key), { signal: AbortSignal.timeout(30000) });
      const body = await r.json();
      row = { ...row, status: r.status, ms: Date.now() - t0, cached: body.search_metadata?.status === 'Cached' || null,
        error: body.error ? String(body.error).slice(0, 120) : null, itineraries: body.error ? [] : derive(body) };
    } catch (e) { row = { ...row, status: null, ms: Date.now() - t0, error: String(e.name || e.message) }; }
    results.push(row);
    console.log(JSON.stringify({ from: s.from, to: s.to, date: s.date, status: row.status, itineraries: row.itineraries?.length ?? 0, error: row.error }));
  }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ builtAt: new Date().toISOString(), approvedBy: opt('--approved-by'), results }, null, 1));
  console.log('wrote .cache/serpapi-pilot/results.json');
}

if (require.main === module) main().catch(e => { console.error(safeMessage(e)); process.exit(1); });
module.exports = { parseSecret, safeMessage, PilotError };
