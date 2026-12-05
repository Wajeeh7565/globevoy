'use strict';
// GV-IGNAV-CALENDAR: which pair-months to refresh next, within a request budget.
// One calendar request covers one directed pair for one month (up to 31 dates: Ignav flexible search).
// Candidates come from what the planners actually use: fare-map shortlists, Explore/Deals destinations, and
// pairs that searches needed (on-demand misses). Score = demand x need x horizon weight / cost:
//   demand  - how often the pair appeared in shortlists or searches (log-damped)
//   need    - 1 - fresh coverage of that month (fully fresh months score 0 and are skipped)
//   horizon - nearer months first (1.0 for months 0-2, 0.6 for 3-6), hot pairs x1.5
//   kind    - outbound and return legs before intercity legs (they appear in every trip from the origin)
function prioritise({ candidates, matrix, nowMs, budget, months }) {
  const scored = [];
  const seen = new Set();
  for (const c of candidates) {
    // A candidate with its own month (an exact operator job) is planned for that month only.
    for (const month of (c.month ? [c.month] : months)) {
      const key = c.from + '>' + c.to + '|' + month;
      if (seen.has(key) || c.from === c.to) continue;
      seen.add(key);
      const cov = matrix.coverage(c.from, c.to, month, nowMs, { hot: !!c.hot });
      const need = 1 - cov.share;
      if (need <= 0 || cov.future === 0) continue;
      const monthsAhead = Math.max(0, months.indexOf(month));
      const horizon = monthsAhead < 3 ? 1 : 0.6;
      const kind = c.kind === 'intercity' ? 0.7 : 1;
      const score = Math.log2(1 + (Number(c.demand) || 1)) * need * horizon * kind * (c.hot ? 1.5 : 1);
      scored.push({ from: c.from, to: c.to, month, kind: c.kind || 'outbound', score: Number(score.toFixed(4)), need: Number(need.toFixed(3)) });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.month.localeCompare(b.month));
  return { selected: scored.slice(0, Math.max(0, budget)), deferred: scored.slice(Math.max(0, budget)) };
}

// Candidate pairs for one origin from a shortlist of destinations (and optional intercity pairs).
function pairsForOrigin(origin, destinations, { intercity = [], hot = new Set() } = {}) {
  const out = [];
  for (const d of destinations) {
    const to = typeof d === 'string' ? d : d.code, demand = typeof d === 'string' ? 1 : d.demand;
    out.push({ from: origin, to, kind: 'outbound', demand, hot: hot.has(to) });
    out.push({ from: to, to: origin, kind: 'return', demand, hot: hot.has(to) });
  }
  for (const p of intercity) out.push({ from: p.from, to: p.to, kind: 'intercity', demand: p.demand || 1 });
  return out;
}

module.exports = { prioritise, pairsForOrigin };
