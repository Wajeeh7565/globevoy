'use strict';
// GV-V54 task C: schedule intelligence (SCHEDULE_PRESCREEN, default off). Synthetic schedules only; no provider request.
const test = require('node:test');
const assert = require('node:assert/strict');
const si = require('../../backend/services/domain/schedules/schedule-intelligence');

const days = (start, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(start + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
const windowsFor = (airport, dates, status = 'ok') => dates.flatMap(d => [{ airport, localDate: d, status }, { airport, localDate: d, status: status === 'ok' ? 'empty' : status }]);
const op = (from, to, date, dep, arr, durationMin, arrDate = date) => ({ from, to, departureLocal: `${date}T${dep}`, arrivalLocal: `${arrDate}T${arr}`, durationMin, operator: null, operatorResolved: false });
const week = days('2027-01-11', 7);
const prov = { provider: 'aerodatabox', collectedFrom: '2027-01-11', collectedTo: '2027-01-17', observedAt: '2026-12-20T00:00:00Z' };
const at = '2026-12-20T00:00:00.000Z';

test('flag is off by default; only shadow and on are recognised', () => {
  assert.equal(si.prescreenMode({}), 'off');
  assert.equal(si.prescreenMode({ SCHEDULE_PRESCREEN: 'shadow' }), 'shadow');
  assert.equal(si.prescreenMode({ SCHEDULE_PRESCREEN: 'ON' }), 'on');
  assert.equal(si.prescreenMode({ SCHEDULE_PRESCREEN: 'yes' }), 'off');
});

test('frequency needs a fully covered week: one covered day is never turned into a weekly frequency', () => {
  const one = si.deriveRouteStats({ operations: [op('LIS', 'OPO', week[0], '08:00', '09:00', 60)], windows: windowsFor('LIS', [week[0]]), provenance: prov, derivedAt: at });
  assert.equal(one.routes[0].frequency, 'insufficient-coverage');
  assert.equal(one.routes[0].fullWeekCovered, false);
  // A failed window makes that day uncovered, so its flights are not counted either.
  const gap = si.deriveRouteStats({ operations: week.map(d => op('LIS', 'OPO', d, '08:00', '09:00', 60)),
    windows: [...windowsFor('LIS', week.slice(0, 3)), ...windowsFor('LIS', [week[3]], 'error'), ...windowsFor('LIS', week.slice(4))], provenance: prov, derivedAt: at });
  assert.equal(gap.routes[0].frequency, 'insufficient-coverage');
  assert.equal(gap.routes[0].operationsInCoveredDays, 6);
});

test('daily, frequent and infrequent classes come from a covered week; provenance and expiry are attached', () => {
  const ops = [...week.map(d => op('LIS', 'OPO', d, '08:00', '09:00', 60)), ...week.slice(0, 5).map(d => op('LIS', 'AGP', d, '12:00', '14:10', 70)), op('LIS', 'RMO', week[2], '23:50', '05:10', 260, week[3])];
  const ds = si.deriveRouteStats({ operations: ops, windows: windowsFor('LIS', week), provenance: prov, derivedAt: at });
  const r = Object.fromEntries(ds.routes.map(x => [x.to, x]));
  assert.equal(r.OPO.frequency, 'daily'); assert.equal(r.AGP.frequency, 'frequent'); assert.equal(r.RMO.frequency, 'infrequent');
  assert.equal(r.RMO.maxArrivalDayOffset, 1);
  assert.equal(r.OPO.evidence, 'published-schedule'); assert.equal(r.OPO.isTicketOrSeat, false);
  assert.equal(r.OPO.provenance.provider, 'aerodatabox'); assert.equal(r.OPO.provenance.observedAt, prov.observedAt);
  assert.equal(ds.expiresAt, '2027-03-20T00:00:00.000Z');
  assert.equal(JSON.stringify(ds).includes('number'), false, 'no flight-level rows are retained');
});

test('screen: no direct flight is unknown, never impractical; expired evidence is unknown', () => {
  const ds = si.deriveRouteStats({ operations: week.map(d => op('LIS', 'OPO', d, '08:00', '09:00', 60)), windows: windowsFor('LIS', week), provenance: prov, derivedAt: at });
  const idx = si.indexStats(ds), now = Date.parse('2027-01-01T00:00:00Z');
  assert.deepEqual(si.screenLeg({ from: 'LIS', to: 'VNO', shortTrip: true }, idx, { now }), { status: 'unknown', reasons: ['no-direct-service-observed-in-covered-week'] });
  assert.equal(si.screenLeg({ from: 'PRG', to: 'LIS' }, idx, { now }).reasons[0], 'departure-airport-not-covered');
  assert.equal(si.screenLeg({ from: 'LIS', to: 'OPO' }, idx, { now }).status, 'practical');
  assert.equal(si.screenLeg({ from: 'LIS', to: 'OPO' }, idx, { now: Date.parse('2027-04-01T00:00:00Z') }).reasons[0], 'no-current-schedule-evidence');
});

test('screen: infrequent late-night service is impractical only on a short trip; otherwise a caution', () => {
  const ops = [op('PRG', 'RMO', week[1], '22:30', '01:40', 130, week[2]), op('PRG', 'RMO', week[4], '22:30', '01:40', 130, week[5])];
  const idx = si.indexStats(si.deriveRouteStats({ operations: ops, windows: windowsFor('PRG', week), provenance: prov, derivedAt: at }));
  const now = Date.parse('2027-01-01T00:00:00Z');
  const short = si.screenLeg({ from: 'PRG', to: 'RMO', shortTrip: true }, idx, { now });
  assert.equal(short.status, 'impractical');
  assert.deepEqual(short.reasons, ['every-observed-arrival-is-late-night', 'infrequent-direct-service']);
  assert.equal(si.screenLeg({ from: 'PRG', to: 'RMO' }, idx, { now }).status, 'caution');
  const it = si.screenItinerary([{ from: 'PRG', to: 'RMO', shortTrip: true }, { from: 'RMO', to: 'YYZ', shortTrip: true }], idx, { now });
  assert.equal(it.status, 'impractical');
  assert.equal(it.legs[1].status, 'unknown');
});
