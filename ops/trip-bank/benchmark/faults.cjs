'use strict';
// The bad days of the benchmark. Everything is normal while the bank is filled; the fault starts with the first counted day.
//   world:   what the suppliers do from then on (see createWorld in world.cjs)
//   closed:  a supplier that refuses every request ({ flights: 402 }), as a used-up monthly quota does
//   builder: what happens to the background checker: 'stopped' (never runs again), 'short' (each run is cut off after a few
//            requests), 'killed' (every second run dies in the middle, without a last word)
//   storage: 'damaged' (every bank row there is becomes unreadable, once), 'down' (the bank's part of the table does not answer)
//   brake:   the emergency brake is on
//   until:   hours after which the fault is over (default: it stays)
const FAULTS = {
  none: {},
  'flights-up': { world: { flights: 1.2 } },
  'hotels-up': { world: { hotels: 1.25 } },
  'slow-hotels': { world: { slowHotels: 2 } },
  timeouts: { world: { lostFlights: 0.1, lostHotels: 0.15 } },
  'missing-routes': { world: { noRoutes: 0.15 } },
  overnight: { world: { overnight: 0.25 } },
  expired: { builder: 'stopped' },
  partial: { builder: 'short' },
  interrupted: { builder: 'killed' },
  damaged: { storage: 'damaged' },
  'storage-down': { storage: 'down' },
  brake: { brake: true },
  // The checker has used up its own allowance: customers go on. And the month's whole allowance is gone: nobody can check anything.
  'checker-allowance-gone': { builder: 'stopped' },
  'month-gone': { closed: { flights: 402 }, builder: 'stopped', until: 24 }
};
// start: when the fault begins, ms.
function fault(name, start) {
  const f = FAULTS[name]; if (!f) throw Error('unknown fault: ' + name); const active = at => at >= start && (!f.until || at < start + f.until * 3600000);
  return { name, active, damages: f.storage === 'damaged', world: at => (active(at) && f.world) || {}, closed: at => (active(at) && f.closed) || {}, builder: at => (active(at) && f.builder) || null, storage: at => (active(at) && f.storage) || null, brake: at => !!f.brake && active(at) };
}
module.exports = { FAULTS, fault };
