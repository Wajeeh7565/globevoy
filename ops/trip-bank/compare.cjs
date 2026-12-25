#!/usr/bin/env node
'use strict';
// Sums up a paired comparison and applies the rule fixed in README.md. Reads the runner's local output only.
//   node ops/trip-bank/compare.cjs <pairs.ndjson> [--pairs 1-21]
const fs = require('node:fs');

function compare(rows, { from = 1, to = Infinity } = {}) {
  const pairs = {}; for (const r of rows) if (!r.notRun && r.pair >= from && r.pair <= to) (pairs[r.pair] ??= {})[r.algorithm] = r;
  const full = Object.values(pairs).filter(p => p.baseline?.ok && p.bank?.ok), median = a => a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : null;
  const side = v => {
    const R = full.map(p => p[v]), cards = R.flatMap(r => r.cards), tries = R.flatMap(r => r.verification?.attempts || []), places = cards.flatMap(c => c.route.split(' > ').map(x => x.replace(/ \d+n$/, '')));
    return { trips: cards.length, fullPages: R.filter(r => r.cards.length >= 3).length, emptyPages: R.filter(r => !r.cards.length).length, multiCity: cards.filter(c => c.multiCity).length, multiCountry: cards.filter(c => c.multiCountry).length,
      differentTrips: new Set(cards.map(c => c.route.replace(/ \d+n/g, ''))).size, cities: new Set(places).size, withPortugal: cards.filter(c => (c.countries || []).includes('PT')).length, liveFlightAndHotel: cards.filter(c => c.flightsLive && c.staysLive).length,
      checksPassed: tries.filter(a => a.reason === 'ok').length, checks: tries.length, explorePriced: R.filter(r => r.explore?.result === 'priced').length, exploreIdeas: R.reduce((n, r) => n + (r.explore?.offered || 0), 0), requests: R.reduce((n, r) => n + (r.counted || 0), 0), medianMs: median(R.map(r => r.searchMs)) };
  };
  const baseline = side('baseline'), bank = side('bank');
  return { completePairs: full.length, baseline, bank, rule: { trips20PercentMore: bank.trips >= baseline.trips * 1.2, twiceMultiCountry: bank.multiCountry >= baseline.multiCountry * 2 && bank.multiCountry > 0, noMoreEmptyPages: bank.emptyPages <= baseline.emptyPages },
    note: 'The 75% rule for banked trips needs the list of banked trips checked; it is not decided here.' };
}
module.exports = { compare };

if (require.main === module) {
  const i = process.argv.indexOf('--pairs'), [from, to] = i < 0 ? [] : process.argv[i + 1].split('-').map(Number);
  console.log(JSON.stringify(compare(fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map(l => JSON.parse(l)), { from, to }), null, 1));
}
