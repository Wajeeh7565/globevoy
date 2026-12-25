#!/usr/bin/env node
'use strict';
// What a trip bank holds: combinations, countries, most repeated cities, and how many trips fit each need. Reads a local folder only.
//   node ops/trip-bank/coverage.cjs <folder that holds trip-bank/> [--list]
const S = require('../../backend/services/domain/opportunities/opportunity-catalogue-store');

function coverage(bank) {
  const add = (o, k) => { o[k] = (o[k] || 0) + 1; }, city = {}, country = {}, region = {}, fit = {}, list = []; let multiCountry = 0, regions = 0, dated = 0;
  for (const g of bank.groups.values()) {
    const variants = [...g.variants.values()], cities = variants[0].order.map(c => bank.cities.get(c)), cc = new Set(cities.map(c => c.countryCode)), rr = new Set(cities.map(c => c.region));
    cities.forEach(c => add(city, c.name)); cc.forEach(c => add(country, c)); rr.forEach(r => add(region, r)); if (cc.size > 1) multiCountry++; if (rr.size > 1) regions++; dated += variants.length;
    const needs = new Set(variants.flatMap(v => (v.fits || []).map(f => `${f.month} ${Math.round(f.budgetUsd / 0.735)} CAD x${f.adults}`))); needs.forEach(n => add(fit, n));
    list.push(cities.map((c, i) => `${c.name} ${variants[0].nights[i]}n`).join(' > '));
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { combinations: bank.groups.size, dated, multiCountry, moreThanOneRegion: regions, cities: top(city), countries: top(country), regions: top(region), fits: Object.fromEntries(Object.entries(fit).sort()), list };
}
module.exports = { coverage };

if (require.main === module) (async () => {
  const bank = await S.catalogueStore(S.fileBackend(process.argv[2]), { prefix: 'trip-bank' }).load('YTO', { now: Date.now() });
  if (!bank || bank.expired) throw Error(bank ? 'the bank has expired' : 'no bank in this folder');
  const c = coverage(bank); if (!process.argv.includes('--list')) delete c.list; console.log(JSON.stringify({ ...c, cityCount: c.cities.length, countryCount: c.countries.length, cities: c.cities.slice(0, 15) }, null, 1));
})().catch(e => { console.error(e.message); process.exitCode = 1; });
