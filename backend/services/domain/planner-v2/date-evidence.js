'use strict';

const { _internal: { addDays, quantile, invNorm, moments } } = require('./planner-core');

function createDateSelector(instance, options, limit, deadlineAt) {
  const stopAt = Math.min(deadlineAt, Date.now() + 60);
  const z = invNorm(options.alpha);
  const near = new Map();
  const inTime = () => Date.now() < stopAt;
  const estimate = parts => {
    if (parts.some(x => !x)) return Infinity;
    const values = parts.map(moments);
    return quantile(values.reduce((s,x) => s+x.mean,0),values.reduce((s,x) => s+x.variance,0),z);
  };
  const { origin, book, fare, stay, cities } = instance;
  const observed = (from,to,date) => book.evidence(from,to,date) === 'observed';
  function durations(code, remaining = options.maxDays) {
    const city = cities.get(code);
    const min = Math.max(options.minNightsFloor, city.minNights || 1);
    const max = Math.min(remaining, city.maxNights || 7);
    return Array.from({length:Math.max(0,max-min+1)}, (_,i) => min+i);
  }
  function single(code,date) {
    let cost=Infinity;
    const first=fare(origin,code,date);
    for (const n of durations(code)) {
      if (!inTime()) return Infinity;
      if (n < options.minDays) continue;
      const back=addDays(date,n);
      cost=Math.min(cost,estimate([first,stay(code,date,n),fare(code,origin,back)]));
    }
    return cost<=limit ? cost : Infinity;
  }
  function continuation(code,date) {
    if (!inTime() || !observed(origin,code,date)) return false;
    if (!near.has(code)) near.set(code,instance.neighbours(code).filter(to => to!==code&&to!==origin&&cities.has(to)));
    const first=fare(origin,code,date);
    for (const n of durations(code)) {
      const hopDate=addDays(date,n);
      const firstStay=stay(code,date,n);
      if (!firstStay) continue;
      for (const to of near.get(code)) {
        if (!inTime()) return false;
        if (!observed(code,to,hopDate)) continue;
        const hop=fare(code,to,hopDate);
        if (!hop) continue;
        const measured = Number.isFinite(hop.durationMinutes) && hop.durationMinutes<=360 && Number.isFinite(hop.stops) && hop.stops<=1;
        // Offline-only sensitivity for route calendars without measured duration.
        if (!measured && !options.offlineRegionalProxy?.(code,to,hopDate,hop)) continue;
        for (const m of durations(to,options.maxDays-n)) {
          if (!inTime()) return false;
          if (n+m<options.minDays) continue;
          const back=addDays(hopDate,m);
          if (!observed(to,origin,back)) continue;
          if (estimate([first,firstStay,hop,stay(to,hopDate,m),fare(to,origin,back)])<=limit) return true;
        }
      }
    }
    return false;
  }
  return (code, ordered, cap) => {
    const base=ordered.slice(0,cap);
    if (!book?.evidence || options.maxCities<2 || ordered.length<=cap || !inTime()) return base;
    if (base.some(date=>continuation(code,date)) || !inTime()) return base;
    const costs=base.map(date=>single(code,date));
    if (!inTime()) return base;
    const cheapest=Math.min(...costs);
    for (const date of ordered.slice(cap)) {
      if (!inTime()) break;
      if (!continuation(code,date)) continue;
      for (let i=base.length-1;i>0;i--) {
        const losesCheapest=Number.isFinite(cheapest) && costs[i]===cheapest && costs.filter(cost=>cost===cheapest).length===1;
        if (losesCheapest && single(code,date)>cheapest) continue;
        if (!inTime()) return base;
        const selected=base.slice();
        selected[i]=date;
        return selected;
      }
    }
    return base;
  };
}

module.exports = { createDateSelector };
