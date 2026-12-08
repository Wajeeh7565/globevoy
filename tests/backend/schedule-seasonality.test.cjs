'use strict';
// GV-V54 Phase 2 review fixes (PR #304): seasonal derivation in schedule-intelligence. Synthetic schedules only.
const test = require('node:test');
const assert = require('node:assert/strict');
const si = require('../../backend/services/domain/schedules/schedule-intelligence');
const adb = require('../../backend/services/providers/schedules/aerodatabox/aerodatabox-fids');
const norm = require('../../backend/services/domain/schedules/schedule-normalize');

const days = (start, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(start + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
const ok = (airport, dates) => dates.map(d => ({ airport, localDate: d, status: 'ok' }));
const op = (from, to, date, dep, arr, durationMin) => ({ from, to, departureLocal: `${date}T${dep}`, arrivalLocal: `${date}T${arr}`, durationMin, operator: null, operatorResolved: false });
const at = '2026-12-20T00:00:00.000Z';

test('season change: frequency comes from the latest fully covered week, and every covered week is reported', () => {
  // London summer schedule starts on the clock-change Sunday (2027-03-28). Covered 22 Mar - 4 Apr; daily from 28 Mar.
  const covered = days('2027-03-22', 14);
  const ops = days('2027-03-28', 8).map(d => op('LHR', 'JFK', d, '10:00', '13:00', 480));
  const r = si.deriveRouteStats({ operations: ops, windows: ok('LHR', covered), derivedAt: at }).routes[0];
  assert.equal(r.frequency, 'daily');
  assert.deepEqual(r.weeks, [{ from: '2027-03-22', to: '2027-03-28', daysWithService: 1, frequency: 'infrequent' },
    { from: '2027-03-29', to: '2027-04-04', daysWithService: 7, frequency: 'daily' }]);
  assert.equal(r.frequencyChangedAcrossWeeks, true);
});

test('months: assigned by local departure date; a week spanning two months is split, never attributed to one', () => {
  const covered = days('2027-01-29', 7); // Fri 29 Jan - Thu 4 Feb
  const ops = covered.map(d => op('LIS', 'OPO', d, '08:00', '09:00', 60));
  const r = si.deriveRouteStats({ operations: ops, windows: ok('LIS', covered), derivedAt: at }).routes[0];
  assert.equal(r.frequency, 'daily');
  assert.deepEqual(r.months, [{ month: '2027-01', coveredDays: 3, daysWithService: 3, operations: 3, fullMonthCovered: false },
    { month: '2027-02', coveredDays: 4, daysWithService: 4, operations: 4, fullMonthCovered: false }]);
});

test('months: a late-evening departure belongs to its local month, not the UTC one', () => {
  // 23:30 Toronto on 31 Jan is 04:30 UTC on 1 Feb.
  const item = { number: 'AC 1', airline: { iata: 'AC' }, codeshareStatus: 'IsOperator', isCargo: false,
    departure: { airport: { iata: 'YYZ', timeZone: 'America/Toronto' }, scheduledTime: { utc: '2027-02-01 04:30Z', local: '2027-01-31 23:30-05:00' } },
    arrival: { airport: { iata: 'YVR', timeZone: 'America/Vancouver' }, scheduledTime: { utc: '2027-02-01 09:30Z', local: '2027-02-01 01:30-08:00' } } };
  const { operations } = norm.buildDataset(adb.movementsFromResponse({ departures: [item] }, { airport: 'YYZ' }));
  const r = si.deriveRouteStats({ operations, windows: ok('YYZ', days('2027-01-25', 8)), derivedAt: at }).routes[0];
  assert.deepEqual(r.months.map(m => [m.month, m.daysWithService]), [['2027-01', 1], ['2027-02', 0]]);
  assert.deepEqual(r.weekdaysObserved, [0]); // Sunday, local
});

test('months: a fully covered month is flagged; coverage counts only covered days', () => {
  const covered = days('2027-02-01', 28);
  const ops = covered.filter((_, i) => i % 7 === 0).map(d => op('LIS', 'FNC', d, '08:00', '09:45', 105));
  const r = si.deriveRouteStats({ operations: ops, windows: ok('LIS', covered), derivedAt: at }).routes[0];
  assert.deepEqual(r.months, [{ month: '2027-02', coveredDays: 28, daysWithService: 4, operations: 4, fullMonthCovered: true }]);
  assert.equal(r.frequency, 'infrequent');
  assert.equal(r.frequencyChangedAcrossWeeks, false);
});
