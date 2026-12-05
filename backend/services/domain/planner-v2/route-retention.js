'use strict';

const { createBoundedArchive, tripSummary } = require('./candidate-archive');

// Retain a cheap label reference per ordered route. Only surviving references
// are converted to trips and passed through the full itinerary guard.
function createRouteRetention({ exactCities, routesPerShape = 96 } = {}) {
  const routes = [null, new Map(), new Map(), new Map()];
  const compare = (a, b) => b.label.u - a.label.u || a.cost - b.cost;
  function add(label, cost, materialize) {
    const size = label.visited.length, group = routes[size];
    if (!group || (exactCities && size !== exactCities)) return;
    const key = size === 1 ? label.visited[0] : label.visited.join('>');
    const previous = group.get(key);
    if (previous && (previous.label.u > label.u || (previous.label.u === label.u && previous.cost <= cost))) return;
    if (previous) {
      previous.label = label;
      previous.cost = cost;
      previous.materialize = materialize;
      return;
    }
    group.set(key, { label, cost, materialize });
    if (group.size < routesPerShape * 2) return;
    const ordered = [...group].sort((a, b) => compare(a[1], b[1]));
    for (const [route] of ordered.slice(routesPerShape)) group.delete(route);
  }
  function trips() {
    return routes.slice(1).flatMap(group => [...group.values()].sort(compare).slice(0, routesPerShape)
      .map(({ label, materialize }) => materialize(label)));
  }
  return { add, trips };
}

function compactFeasible(incumbent, discovered, cities, themes) {
  const archive = createBoundedArchive({ capacity: 400, policy: 'balanced', summarize: t => tripSummary(t, cities, themes) });
  for (const t of incumbent) archive.add(t);
  for (const t of discovered) archive.add(t);
  return archive.labels();
}

module.exports = { createRouteRetention, compactFeasible };
