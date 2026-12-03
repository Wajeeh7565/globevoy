'use strict';
// GV-REC-V2-012: seeded synthetic planner instances for tests and experiments. No real prices: fares follow
// distance with date noise, stays a per-city nightly price; values and stay limits are random but fixed by seed.
const DAY = 86400000;
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

function synthetic(seed, { cities = 12, days = 14, start = '2027-03-01', origin = 'ORG', neighbours = 6, sd = 0.2, missing = 0.1 } = {}) {
  const r = rng(seed), codes = Array.from({ length: cities }, (_, i) => 'C' + String(i).padStart(2, '0'));
  const pos = new Map([[origin, [0, 0]], ...codes.map(c => [c, [3 + r() * 6, (r() - 0.5) * 6]])]);
  const country = new Map(codes.map((c, i) => [c, 'K' + (i % Math.max(2, Math.floor(cities / 2)))]));
  const catalogue = codes.map(c => ({ code: c, countryCode: country.get(c), value: 0.5 + r(), minNights: 1 + Math.floor(r() * 2), maxNights: 3 + Math.floor(r() * 3), depth: 0.7 + r() * 0.25, nightly: 40 + r() * 120 }));
  const dates = Array.from({ length: days }, (_, i) => addDays(start, i));
  const fares = new Map();
  const all = [origin, ...codes], horizon = days + 20;
  for (const a of all) for (const b of all) {
    if (a === b) continue;
    const [x1, y1] = pos.get(a), [x2, y2] = pos.get(b), dist = Math.hypot(x1 - x2, y1 - y2), base = 60 + 90 * dist;
    for (let i = 0; i < horizon; i++) { if (r() < missing) continue; fares.set(`${a}>${b}@${addDays(start, i)}`, base * (0.75 + 0.6 * r())); }
  }
  const byCode = new Map(catalogue.map(c => [c.code, { ...c, value: () => c.value }]));
  const near = new Map(all.map(a => [a, all.filter(b => b !== a).sort((b1, b2) => {
    const d = c => Math.hypot(pos.get(a)[0] - pos.get(c)[0], pos.get(a)[1] - pos.get(c)[1]); return d(b1) - d(b2) || (b1 < b2 ? -1 : 1); }).slice(0, neighbours)]));
  const instance = {
    origin, dates, cities: byCode,
    neighbours: c => c === origin ? codes.slice() : near.get(c),
    fare: (a, b, d) => { const p = fares.get(`${a}>${b}@${d}`); return p ? { mu: Math.log(p), sd, medianUsd: Math.round(p), stops: p > 600 ? 1 : 0, source: 'synthetic' } : null; },
    stay: (c, d, n) => { const x = byCode.get(c); if (!x) return null; const p = x.nightly * n; return { mu: Math.log(p), sd: sd * 1.5, medianUsd: Math.round(p), tier: 'standard' }; }
  };
  return { instance, catalogue, fares, codes };
}

module.exports = { synthetic, rng, addDays };
