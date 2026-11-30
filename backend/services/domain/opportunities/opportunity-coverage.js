'use strict';
// Aggregate coverage of a set of built catalogues: counts only, no fare values, so the report
// can be shared without storing provider-derived data.
//   worldwide: supported / built / skipped origins, groups, unique destination combinations,
//              destinations, countries, region combinations
//   focus:     per origin x party x budget, opportunities that fit the protected 90% on cached
//              estimates (NOT bookable; every trip is live-checked before it is shown)
const engine = require('./opportunity-engine');

const TARGET_BUDGETS_CAD = [1000, 1500, 2000, 2500, 3000, 3500, 4000, 5000, 6000];

// catalogues: Map origin -> decoded catalogue {cities, groups}; usdPerCad for budgets.
function coverage({ catalogues, generation, focus = [], budgetsCad = TARGET_BUDGETS_CAD, parties = [1, 2], usdPerCad = 0.735 }) {
  const combos = new Set(), destinations = new Set(), countries = new Set(), regions = new Set(), byRegionCombo = {};
  let groups = 0, pairs = 0, triples = 0, variants = 0;
  for (const cat of catalogues.values()) for (const g of cat.groups.values()) {
    groups++; g.size === 2 ? pairs++ : triples++; variants += g.variants.size; combos.add(g.key);
    const v = g.variants.values().next().value, cs = v.order.map(c => cat.cities.get(c)).filter(Boolean);
    cs.forEach(c => { destinations.add(c.cityId); countries.add(c.countryCode); regions.add(c.region); });
    const rk = [...new Set(cs.map(c => c.region))].sort().join('+'); byRegionCombo[rk] = (byRegionCombo[rk] || 0) + 1;
  }
  const focusOut = {};
  for (const code of focus) {
    const cat = catalogues.get(code); if (!cat) { focusOut[code] = null; continue; }
    const rows = [];
    for (const adults of parties) for (const cad of budgetsCad) {
      const req = { spendUsd: cad * usdPerCad * 0.9, party: engine.party({ adults }) };
      const fit = [];
      for (const g of cat.groups.values()) { const s = engine.scoreGroup(g, req, cat.cities, null); if (s) fit.push(s); }
      const cs = new Set(), cc = new Set(), rc = new Set();
      for (const s of fit) { const c = s.variant.order.map(x => cat.cities.get(x)); c.forEach(x => { cs.add(x.cityId); cc.add(x.countryCode); }); rc.add([...new Set(c.map(x => x.region))].sort().join('+')); }
      const americas = fit.filter(s => s.variant.order.every(x => ['latin-america', 'north-america'].includes(cat.cities.get(x).region))).length;
      rows.push({ adults, cad, opportunities: fit.length, pairs: fit.filter(s => s.group.size === 2).length, triples: fit.filter(s => s.group.size === 3).length,
        cities: cs.size, countries: cc.size, regionCombos: rc.size, americas,
        inBestUseBand: fit.filter(s => s.use >= 0.85 / 0.9 && s.use <= 1).length });
    }
    focusOut[code] = rows;
  }
  return {
    tier: 'cached-estimates-not-bookable',
    worldwide: { supportedOrigins: generation.supported, built: generation.built, skipped: generation.skippedByReason, groups, pairs, triples, variants,
      uniqueDestinationCombinations: combos.size, destinations: destinations.size, countries: countries.size, regions: regions.size, regionCombinations: Object.keys(byRegionCombo).length, byRegionCombo },
    focus: focusOut
  };
}

module.exports = { TARGET_BUDGETS_CAD, coverage };
