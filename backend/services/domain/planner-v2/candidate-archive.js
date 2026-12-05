'use strict';

const bestFirst = (a, b) => b.utility - a.utility || a.cost - b.cost || a.key.localeCompare(b.key);
const cheapest = (a, b) => a.cost - b.cost || bestFirst(a, b);
const selected = (a, b, metric) => (b[metric] ?? -Infinity) - (a[metric] ?? -Infinity) || bestFirst(a, b);
const first = (rows, order) => rows.reduce((a, b) => !a || order(a, b) > 0 ? b : a, null);
const identity = t => [t.start, t.end, t.key].join('|');
const citySet = cities => [...cities].sort().join('|');

function frontier(rows) {
  let value = -Infinity;
  return [...rows].sort(cheapest).filter(r => {
    if (r.utility <= value) return false;
    value = r.utility;
    return true;
  });
}

function compact(rows, capacity, policy) {
  const all = [...new Map(rows.map(r => [r.key, r])).values()];
  if (all.length <= capacity) return all;
  const kept = new Map(), perRoute = new Map();
  const shapes = [...new Set(all.map(r => r.size))].sort();
  const groups = shapes.map(size => all.filter(r => r.size === size));
  function take(row, force = false) {
    if (!row || kept.size >= capacity || kept.has(row.key)) return false;
    const n = perRoute.get(row.route) || 0;
    if (!force && policy === 'balanced' && n >= 4) return false;
    kept.set(row.key, row);
    perRoute.set(row.route, n + 1);
    return true;
  }
  // Reserve prices first. Protect strong interest and sourced comfort separately.
  if (policy === 'utility') take(first(all, cheapest), true);
  else {
    groups.forEach(group => take(first(group, cheapest), true));
    groups.forEach(group => take(first(group, bestFirst), true));
  }
  if (policy === 'balanced') for (const metric of ['interest', 'comfort']) {
    groups.forEach(group => take(first(group.filter(r => Number.isFinite(r[metric])), (a, b) => selected(a, b, metric)), true));
  }
  const front = frontier(all);
  const frontSlots = Math.max(0, Math.min(capacity - kept.size, Math.floor(capacity / 4)));
  const frontRows = front.length <= frontSlots ? front : Array.from({ length: frontSlots }, (_, i) =>
    front[Math.round(i * (front.length - 1) / Math.max(1, frontSlots - 1))]);
  frontRows.forEach(row => take(row, true));
  // A floor per available shape. An under-filled shape leaves capacity for the remaining shapes.
  const reserve = policy === 'utility' ? 0 : Math.floor(Math.max(0, capacity - kept.size) / Math.max(1, shapes.length));
  for (const group of groups) {
    let remaining = reserve;
    for (const row of group.sort(bestFirst)) {
      if (remaining <= 0) break;
      if (take(row)) remaining--;
    }
  }
  for (const row of all.sort(bestFirst)) take(row);
  return [...kept.values()];
}

function createBoundedArchive({ capacity, policy, summarize }) {
  if (!['utility', 'shapes', 'balanced'].includes(policy) || !Number.isInteger(capacity) || capacity < 1) throw new Error('Invalid candidate archive');
  let rows = [];
  return {
    add(item, cost) {
      const info = summarize(item, cost);
      if (!info) return;
      rows.push({ ...info, item });
      if (rows.length >= capacity * 2) rows = compact(rows, capacity, policy);
    },
    labels: () => compact(rows, capacity, policy).map(r => r.item),
  };
}

function tripSummary(t, cities, wanted) {
  const scores = t.cities.flatMap(c => wanted.map(theme => cities.get(c)?.themes?.[theme])).filter(Number.isFinite);
  const observed = t.legs.filter(l => Number.isFinite(l.stops) && l.durationMinutes > 0);
  return { key: identity(t), route: citySet(t.cities), size: t.cities.length, cost: t.planningUsd, utility: t.utility,
    interest: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
    comfort: observed.length === t.legs.length
      ? -observed.reduce((a, l) => a + l.durationMinutes + 90 * l.stops, 0) / observed.length : null };
}

module.exports = { createBoundedArchive, tripSummary, identity, citySet };
