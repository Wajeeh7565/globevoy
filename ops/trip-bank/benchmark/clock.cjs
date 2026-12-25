'use strict';
// A clock that moves by itself: waiting costs no real time, and a search of 15 seconds is simulated in a few milliseconds with every
// timeout, deadline and reply time in the right order. Install it before any product code is loaded.
const real = { Date: globalThis.Date, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setImmediate: globalThis.setImmediate };
let now = 0, seq = 0; const queue = [];
function insert(t) { let lo = 0, hi = queue.length; while (lo < hi) { const m = (lo + hi) >> 1; if (queue[m].at < t.at || (queue[m].at === t.at && queue[m].seq < t.seq)) lo = m + 1; else hi = m; } queue.splice(lo, 0, t); }
class VirtualDate extends real.Date { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }
class Timer { ref() { return this; } unref() { return this; } hasRef() { return true; } [Symbol.toPrimitive]() { return this.seq; } [Symbol.dispose]() { this.dead = true; } }
function install(start) {
  now = start; globalThis.Date = VirtualDate;
  globalThis.setTimeout = (fn, ms = 0, ...args) => { const t = Object.assign(new Timer(), { at: now + Math.max(0, Number(ms) || 0), seq: ++seq, fn, args }); insert(t); return t; };
  globalThis.clearTimeout = t => { if (t instanceof Timer) t.dead = true; else if (t) real.clearTimeout(t); };
}
const tick = () => new Promise(r => real.setImmediate(r));
// Runs until a promise settles, moving the clock from one timer to the next.
async function until(promise) {
  let done = false, value, error, idle = 0; promise.then(v => { done = true; value = v; }, e => { done = true; error = e || Error('rejected'); });
  while (true) {
    await tick(); if (done) break;
    let t; do t = queue.shift(); while (t?.dead);
    if (!t) { if (++idle > 5000) throw Error('nothing left to wait for'); continue; }
    idle = 0; now = Math.max(now, t.at); t.fn(...t.args);
  }
  if (error) throw error; return value;
}
// Jumps to a moment, dropping what was still waiting (a frozen Lambda does the same between two requests).
const jump = at => { queue.length = 0; now = Math.max(now, at); };
module.exports = { install, until, jump, now: () => now, real };
