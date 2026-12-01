'use strict';
// Offline: hotel price memory (GV-HOTEL-MEMORY-001). Real Nuitee prices from live
// checks are remembered per city as a ratio to the model, and the search plans that
// city with it; storage errors never block a search.
const test = require('node:test');
const assert = require('node:assert/strict');
const memory = require('../../backend/services/domain/live-fares/hotel-price-memory');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { fixture } = require('./fare-map-fixtures.cjs');

test('the search plans a city with its learned ratio instead of the general margin', async () => {
  const f = fixture();
  const base = await optimizer.search(f.query, { ...f.options, rows: f.rows });
  assert.ok(base.tours.length);
  const t = base.tours[0], cities = t.stops.map(s => s.cityId);
  // Teach the memory that these cities cost 3x the model: the trip no longer fits.
  const ratios = new Map(cities.map(c => [memory._internal.attr(c), { ratio: 3, n: 3, at: Date.now() }]));
  const learned = await optimizer.search(f.query, { ...f.options, rows: f.rows, hotelRatios: ratios });
  assert.ok(learned.diagnostics.learnedHotelCities > 0);
  assert.ok(!learned.tours.some(x => x.stops.map(s => s.cityId).join('>') === cities.join('>')), 'that trip is no longer offered');
  // Learned cheaper than the margin (ratio 1.0): planned at 1.05x, so more trips fit.
  const cheap = new Map(f.rows.map(r => [memory._internal.attr(r.unifiedRegistry.cityId), { ratio: 1, n: 3, at: Date.now() }]));
  const relaxed = await optimizer.search({ ...f.query, budget: 900 }, { ...f.options, rows: f.rows, hotelRatios: cheap });
  const strict = await optimizer.search({ ...f.query, budget: 900 }, { ...f.options, rows: f.rows });
  assert.ok(relaxed.tours.length >= strict.tours.length);
});
