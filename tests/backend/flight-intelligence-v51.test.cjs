'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { catalogue } = require('../../backend/services/domain/planner-v2/city-catalogue');
const { addBriefEvidence, recommend, selectPortfolio } = require('../../backend/services/domain/flight-intelligence/brief-options');
const cities = new Map(catalogue({ codes: ['LIS', 'OPO', 'MAD', 'FLL', 'YYC'] }).map(c => [c.code, c]));
const europe = { regions: ['Europe'], minCountries: 2 };

function trip(codes, price, { day = '12', hours = 48, minutes = null, supported = true, brief = europe } = {}) {
  const start = '2027-01-' + day;
  return addBriefEvidence({ cities: codes, start, end: '2027-01-24', key: codes.join('>'), planningUsd: price, pWithinLimit: .93,
    legs: ['YTO', ...codes].map((from, i) => ({ from, to: codes[i] ?? 'YTO', date: start })),
    stays: codes.map(city => ({ city, checkIn: start, nights: 3 })),
    assessment: { feasible: true, travel: { usefulHours: codes.map(() => hours), scheduledMinutes: minutes,
      connections: minutes == null ? null : 0, hotelChanges: codes.length - 1 },
    interests: { matches: codes.map(() => ({ hits: supported ? [{ interest: 'culture' }] : [] })), score: 4 } } }, cities, brief);
}

test('savings can remain cheap while an incoherent or out-of-region trip cannot become Balanced', () => {
  const cheap = trip(['FLL'], 400, { supported: false });
  const detour = trip(['YYC', 'LIS'], 600);
  const portugal = trip(['LIS'], 680);
  const iberia = trip(['MAD', 'LIS'], 800);
  const r = recommend([cheap, detour, portugal, iberia], { limitUsd: 850, submittedUsd: 900 });
  assert.equal(r.savings, cheap);
  assert.equal(r.savingsComparisonOnly, true);
  assert.equal(r.balanced, iberia);
  assert.equal(detour.briefFit.geographyOk, false);
  assert.equal(iberia.briefFit.countryPreferenceMet, true);
});

test('strict and opt-in flexible upgrades use different ceilings and require evidence', () => {
  const balanced = trip(['LIS'], 700, { minutes: 900, hours: 65 });
  const quicker = trip(['MAD'], 910, { minutes: 800, hours: 55 });
  const extra = trip(['LIS', 'MAD'], 925, { hours: 65 });
  const unknown = trip(['MAD'], 920, { hours: 55 });
  const r = recommend([balanced], { limitUsd: 800, submittedUsd: 900, flexiblePool: [balanced, quicker, extra, unknown], flexibleLimitUsd: 960 });
  assert.equal(r.comfort, null);
  assert.equal(r.adventure, null);
  assert.equal(r.flexible.comfort, quicker);
  assert.equal(r.flexible.adventure, extra);
  assert.equal(recommend([balanced], { limitUsd: 800, submittedUsd: 900, flexiblePool: [unknown], flexibleLimitUsd: 960 }).flexible.comfort, null);
});

test('the experimental selector preserves the incumbent affordable anchor and improves only within existing sends', () => {
  const anchor = trip(['LIS'], 550);
  const repeat = trip(['LIS'], 570, { day: '14' });
  const alternate = trip(['MAD'], 590, { day: '15' });
  const cheapWrong = trip(['FLL'], 400, { supported: false });
  assert.deepEqual(selectPortfolio([anchor, repeat], [anchor, repeat, alternate, cheapWrong], 900), [anchor, alternate]);
});
