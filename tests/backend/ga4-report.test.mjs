// GV-ANALYTICS-GA4: offline checks of the GA4 report helpers (no network, no Google client).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, toTable, render, explainError, REPORTS } from '../../ops/analytics/ga4/ga4-report.mjs';

test('arguments: numeric property id required; measurement id rejected; days range', () => {
  assert.deepEqual(parseArgs(['--property', '123456789', '--days', '30'], {}).errors, []);
  assert.equal(parseArgs(['--property', 'properties/123456789'], {}).property, '123456789');
  assert.match(parseArgs(['--property', 'G-ABC123XYZ'], {}).errors[0], /measurement id/);
  assert.equal(parseArgs([], {}).property, '566694199', 'defaults to GlobeVoy Production');
  assert.equal(parseArgs(['--property', 'abc'], {}).errors.length, 1);
  assert.equal(parseArgs(['--days', '0'], { GA4_PROPERTY_ID: '123456789' }).errors.length, 1);
});

test('tables: formats metrics, handles empty results', () => {
  const r = REPORTS.find(x => x.title === 'Countries');
  const t = toTable(r, { rows: [{ dimensionValues: [{ value: 'Canada' }], metricValues: [{ value: '1234' }, { value: '2000' }] }] });
  assert.deepEqual(t.rows[0], ['Canada', '1,234', '2,000']);
  assert.match(render(t), /Canada/);
  assert.match(render(toTable(r, { rows: [] })), /no data/);
  const totals = toTable(REPORTS[0], { rows: [{ metricValues: ['5', '3', '7', '20', '90', '0.5123', '61.4'].map(value => ({ value })) }] });
  assert.equal(totals.rows[0][5], '51.2%');
});

test('errors map to actionable messages', () => {
  assert.match(explainError(new Error('Could not load the default credentials.')), /^NO_CREDENTIALS/);
  assert.match(explainError({ code: 7, details: 'User does not have sufficient permissions for this property.' }), /^PERMISSION_DENIED/);
  assert.match(explainError({ code: 7, details: 'Google Analytics Data API has not been used in project 1 before or it is disabled.' }), /^API_DISABLED/);
  assert.match(explainError({ code: 8, details: 'Exhausted property tokens per day' }), /^QUOTA/);
  assert.match(explainError({ code: 3, details: 'INVALID_ARGUMENT: property' }), /^INVALID_ARGUMENT/);
  assert.match(explainError({ code: 16, details: 'x' }), /^UNAUTHENTICATED/);
});
