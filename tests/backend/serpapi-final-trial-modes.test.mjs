// GV-PROVIDER-RESEARCH: the final SerpApi trial runs provider by provider and never exceeds seven requests.
// Imports only the mode parser; nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MODES, MAX_REQUESTS, parseModes } from '../../ops/serpapi/final-trial.mjs';

test('the trial is capped at seven requests and Airbnb is not a mode', () => {
  assert.deepEqual(MODES, { deals: 1, omio: 3, booking: 2, expedia: 1 });
  assert.equal(MAX_REQUESTS, 7);
  assert.equal(parseModes('airbnb'), null);
});

test('modes parse singly, as a list and as all; anything else is refused', () => {
  assert.deepEqual(parseModes('deals'), ['deals']);
  assert.deepEqual(parseModes('Booking, omio'), ['omio', 'booking']);
  assert.deepEqual(parseModes('all'), ['deals', 'omio', 'booking', 'expedia']);
  assert.equal(parseModes(true), null, '--only with no value');
  assert.equal(parseModes(undefined), null);
  assert.equal(parseModes('deals,hotels'), null);
});
