'use strict';
// GV-IGNAV-CALENDAR: Ignav flexible search ("cheapest dates", up to 31 departure dates per directed pair) as a
// calendar source. NOT INTEGRATED YET: the response fields (price basis, stops, duration, one-way vs return)
// must first be confirmed from Ignav's documentation (GV_REC_V2_STRATEGY.md, section 4, marks them as an
// assumption). Until then this source refuses every request, so no Ignav calendar call can be made.
// When integrated it must: reserve with quotaPurpose 'calendar' (Ignav spending guard purpose cap), request one
// adult in USD, and return cells in the calendar-matrix contract.
function createIgnavCalendarSource() {
  return {
    name: 'ignav-flexible-search',
    integrated: false,
    async fetchMonth() { return { ok: false, reason: 'ignav-calendar-not-integrated', cells: [] }; }
  };
}

module.exports = { createIgnavCalendarSource };
