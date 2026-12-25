#!/usr/bin/env node
'use strict';
// GV-REC-BREAKTHROUGH-010, small paid test (needs its own approval): is one multi-city ticket cheaper than the separate
// one-way tickets GlobeVoy adds up today? Every trip is asked both ways at the same moment.
//
//   node ops/trip-bank/ticket-shape-test.cjs                                     plan: prints the requests, sends nothing
//   IGNAV_API_KEY=... node ops/trip-bank/ticket-shape-test.cjs --run --approved-by <name> --out .cache/ticket-shape.ndjson
//
// 24 trips from Toronto: 24 whole-trip requests + 72 one-way requests = 96, the hard cap (US$0.19 at US$0.002). One attempt
// each, no retries, stops at the first refusal. Keeps prices and carriers only: no booking link, no identifier. The key is
// read from the environment and never printed. Nothing here is used by the website.
const fs = require('node:fs');
const PAIRS = [['LIS', 'MAD'], ['OPO', 'BCN'], ['AGP', 'LIS'], ['PRG', 'BUD'], ['ATH', 'FCO'], ['WAW', 'KRK'], ['DUB', 'EDI'], ['CMN', 'LIS'], ['BOG', 'CTG'], ['LIM', 'BOG'], ['PTY', 'SJO'], ['BKK', 'SGN']];
const STARTS = ['2027-02-09', '2027-03-09'], CAP = 96, HOME = 'YYZ';
const plus = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
const trips = PAIRS.flatMap(([a, b]) => STARTS.map(d => [
  { origin: HOME, destination: a, departure_date: d },
  { origin: a, destination: b, departure_date: plus(d, 5) },
  { origin: b, destination: HOME, departure_date: plus(d, 10) }]));
const requests = trips.length * 4;
const cheapest = j => (j?.itineraries || []).filter(i => Number(i?.price?.amount) > 0).sort((x, y) => x.price.amount - y.price.amount)[0];

// write(line): receives one JSON line per trip.
async function run({ key, write, send = fetch }) {
  let sent = 0;
  const ask = async (path, body) => {
    if (++sent > CAP) throw Error('request cap');
    const r = await send('https://ignav.com/api' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ ...body, adults: 1, market: 'CA' }), signal: AbortSignal.timeout(30000) });
    if ([401, 402, 403, 429].includes(r.status)) throw Error('supplier refused: ' + r.status);
    if (!r.ok) return null;
    const c = cheapest(await r.json());
    return c ? { amount: c.price.amount, currency: c.price.currency, mixed: c.has_mixed_carriers ?? null } : null;
  };
  for (const legs of trips) {
    const [whole, ...single] = await Promise.all([ask('/fares/search', { legs }), ...legs.map(l => ask('/fares/one-way', l))]);
    const sum = single.every(Boolean) ? single.reduce((n, x) => n + x.amount, 0) : null;
    const comparable = whole && sum && single.every(x => x.currency === whole.currency);
    write(JSON.stringify({ at: new Date().toISOString(), route: legs.map(l => l.origin).join('>'), date: legs[0].departure_date, whole, oneWays: single, sum, saving: comparable ? +(1 - whole.amount / sum).toFixed(3) : null }));
  }
  return sent;
}

module.exports = { trips, requests, CAP, run };

if (require.main === module) {
  const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1]; };
  if (!argv.includes('--run')) {
    for (const t of trips) console.log(t.map(l => `${l.origin}>${l.destination} ${l.departure_date}`).join(', '));
    console.log(`${requests} requests, about US$${(requests * 0.002).toFixed(2)}. Nothing was sent.`);
  } else if (!opt('--approved-by') || !process.env.IGNAV_API_KEY || !opt('--out')) {
    console.error('refused: --approved-by, --out and IGNAV_API_KEY are required'); process.exitCode = 2;
  } else {
    const out = opt('--out');
    run({ key: process.env.IGNAV_API_KEY, write: line => fs.appendFileSync(out, line + '\n') }).then(n => console.log('sent', n),
      e => { console.error('stopped:', /^(request cap|supplier refused)/.test(e.message) ? e.message : e.name); process.exitCode = 1; });
  }
}
