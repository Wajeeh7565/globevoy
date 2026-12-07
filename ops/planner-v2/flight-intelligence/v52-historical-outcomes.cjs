'use strict';

// Published controlled trials from December 4. These observations are attached as
// historical context and never satisfy a post-collection workload's verification.
const trial = (version, budgetCad, cities, outcome, display, extra = {}) => ({
  observedOn: '2026-12-04', version, budgetCad, cities, outcome, display,
  source: 'docs/releases/GV-REC-V2-V' + version + '-VALIDATION.md', ...extra,
});

module.exports = [
  trial(46, 1500, ['FLL'], 'passed', 'shown', { totalCad: 1096 }),
  trial(46, 1500, ['YWG'], 'passed', 'shown', { totalCad: 815 }),
  trial(46, 2500, ['OPO', 'MAD'], 'flight-check-passed-final-itinerary-guard-rejected', 'withheld'),
  trial(46, 2500, ['MEX'], 'passed', 'shown', { totalCad: 1551 }),
  trial(46, 2500, ['CHI'], 'passed', 'shown', { totalCad: 1127 }),
  trial(46, 2500, ['CMN', 'AGP'], 'final-itinerary-guard-rejected', 'withheld'),
  trial(46, 2500, ['LIS'], 'verification-deadline', 'withheld'),
  trial(46, 3000, ['LIS', 'MAD', 'OPO'], 'flight-check-passed-final-itinerary-guard-rejected', 'withheld'),
  trial(46, 3000, ['FLL'], 'passed', 'shown', { totalCad: 1040 }),
  trial(46, 3000, ['MEX'], 'passed', 'shown', { totalCad: 1551 }),
  trial(46, 3000, ['LIS', 'AGP'], 'final-itinerary-guard-rejected', 'withheld'),
  trial(46, 3000, ['CAI'], 'verification-deadline', 'withheld'),
  trial(47, 2500, ['BCN'], 'live-lodging-above-protected-budget', 'withheld'),
  trial(47, 2500, ['MEX'], 'passed', 'shown', { totalCad: 1547 }),
  trial(47, 2500, ['CHI'], 'verification-deadline', 'withheld'),
  trial(47, 2500, ['CMN', 'AGP'], 'final-itinerary-guard-rejected', 'withheld'),
  trial(47, 3000, ['OPO', 'MAD'], 'passed-flight-lodging-stay-and-budget', 'shown',
    { start: '2027-02-02', end: '2027-02-12', totalCad: 2552, onwardFlightMinutes: 1145 }),
  trial(47, 3000, ['MEX'], 'passed', 'shown', { totalCad: 1547 }),
  trial(47, 3000, ['LIS', 'AGP'], 'final-itinerary-guard-rejected', 'withheld'),
];
