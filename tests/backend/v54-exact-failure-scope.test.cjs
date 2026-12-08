'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { candidateKey, exactFailure } = require('../../backend/services/domain/opportunities/verification-failure-scope');
const tour = { legs:[{from:{code:'YYZ'},to:{code:'MEX'},departureDate:'2027-01-10'}],
  stops:[{cityId:'mexico-city-mx',arrivalDate:'2027-01-10',departureDate:'2027-01-16',nights:6}] };
const query = {adults:1,budget:2500,currency:'CAD'};
test('only definitive evidence scopes a failure to the exact candidate dates and party', () => {
  const fail = {reason:'fare-map-hotels-not-all-live'};
  assert.equal(exactFailure(tour,query,fail),null);
  const stated = category=>({...fail,verification:{attempt:{stayRateFailures:[{category}]}}});
  assert.equal(exactFailure(tour,query,stated('provider-error')),null);
  const entry=exactFailure(tour,query,stated('empty-offers'));
  assert.equal(entry.scope,'availability');
  assert.notEqual(entry.check,candidateKey(tour,{...query,adults:2}));
  const next={...tour,legs:[{...tour.legs[0],departureDate:'2027-01-11'}]};
  assert.notEqual(entry.check,candidateKey(next,query));
  assert.equal(exactFailure(tour,query,{reason:'stopped-live-check-time-limit'}),null);
  assert.equal(exactFailure(tour,query,{reason:'fare-map-live-total-exceeds-protected-budget'}).scope,'price');
});
