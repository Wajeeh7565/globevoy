#!/usr/bin/env node
// GV-ANALYTICS-GA4: read-only GA4 Data API test report (runReport, aggregated data only).
//
//   npm install --prefix ops/analytics/ga4
//   node ops/analytics/ga4/ga4-report.mjs --days 7     (property 566694199 by default; --days 30, --json)
//
// Auth: Application Default Credentials only. Either
//   gcloud auth application-default login --scopes=https://www.googleapis.com/auth/analytics.readonly,https://www.googleapis.com/auth/cloud-platform
// or GOOGLE_APPLICATION_CREDENTIALS=<path to a service-account key kept OUTSIDE the repo>.
// The identity needs Viewer on the GA4 property, and the Google Analytics Data API must be
// enabled in the Cloud project. See docs/analytics/ga4-setup.md. No credentials live here,
// and this script never prints mock or sample data.
import { pathToFileURL } from 'node:url';

// GlobeVoy Production (stream 16459194188, G-9S8FY4GKGD). Override with --property or GA4_PROPERTY_ID.
export const DEFAULT_PROPERTY_ID = '566694199';

export const REPORTS = [
  { title: 'Totals', dimensions: [], metrics: ['activeUsers', 'newUsers', 'sessions', 'screenPageViews', 'eventCount', 'engagementRate', 'averageSessionDuration'] },
  { title: 'Traffic sources (session source / medium)', dimensions: ['sessionSource', 'sessionMedium'], metrics: ['sessions', 'activeUsers'], limit: 10 },
  { title: 'Countries', dimensions: ['country'], metrics: ['activeUsers', 'sessions'], limit: 10 },
  { title: 'Device categories', dimensions: ['deviceCategory'], metrics: ['activeUsers', 'sessions'], limit: 5 },
  { title: 'Top pages', dimensions: ['pagePath'], metrics: ['screenPageViews', 'activeUsers'], limit: 10 },
  { title: 'Events', dimensions: ['eventName'], metrics: ['eventCount'], limit: 15 }
];

export function parseArgs(argv, env = process.env) {
  const get = k => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : undefined; };
  const property = String(get('property') || env.GA4_PROPERTY_ID || DEFAULT_PROPERTY_ID).replace(/^properties\//, '').trim();
  const days = Number(get('days') || env.GA4_DAYS || 7);
  const errors = [];
  if (/^G-/i.test(property)) errors.push('That is a measurement id (G-...). Use the numeric property id from GA4 Admin > Property details.');
  else if (!/^\d{6,12}$/.test(property)) errors.push('GA4 property id missing or not numeric. Use --property 123456789 or set GA4_PROPERTY_ID.');
  if (!(Number.isInteger(days) && days >= 1 && days <= 365)) errors.push('--days must be an integer from 1 to 365 (7 or 30 typical).');
  return { property, days, json: argv.includes('--json'), errors };
}

function fmt(metric, v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '');
  if (metric === 'engagementRate') return (n * 100).toFixed(1) + '%';
  if (metric === 'averageSessionDuration') return n.toFixed(0) + 's';
  return Number.isInteger(n) ? n.toLocaleString('en-CA') : n.toFixed(2);
}

/** A runReport response as { headers, rows } of display strings. */
export function toTable(report, res) {
  const headers = [...report.dimensions, ...report.metrics];
  const rows = (res?.rows || []).map(r => [
    ...(r.dimensionValues || []).map(v => v.value || '(not set)'),
    ...(r.metricValues || []).map((v, i) => fmt(report.metrics[i], v.value))
  ]);
  return { headers, rows, dimensionCount: report.dimensions.length };
}

/** Plain-text table: dimensions left-aligned, metrics right-aligned. */
export function render({ headers, rows, dimensionCount = 0 }) {
  if (!rows.length) return '  (no data in this range - is the tag installed and collecting?)';
  const w = headers.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i]).length)));
  const line = r => '  ' + r.map((c, i) => i < dimensionCount ? String(c).padEnd(w[i]) : String(c).padStart(w[i])).join('  ');
  return [line(headers), '  ' + w.map(n => '-'.repeat(n)).join('  '), ...rows.map(line)].join('\n');
}

/** gRPC / auth failures -> an actionable message. */
export function explainError(e) {
  const code = e?.code, msg = String(e?.details || e?.message || e);
  if (/default credentials/i.test(msg)) return 'NO_CREDENTIALS: no Application Default Credentials found. Follow docs/analytics/ga4-setup.md.';
  if (/invalid_grant|reauth/i.test(msg)) return 'AUTH_EXPIRED: credentials expired or revoked. Run gcloud auth application-default login again, or use a current key.';
  if (/SERVICE_DISABLED|has not been used in project|it is disabled/i.test(msg)) return 'API_DISABLED: enable "Google Analytics Data API" in the Cloud project of these credentials. ' + msg;
  if (/insufficient.*scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(msg)) return 'SCOPE: the credentials lack the analytics.readonly scope. Re-run the gcloud login with --scopes (see setup doc).';
  if (code === 7 || /PERMISSION_DENIED|sufficient permissions/i.test(msg)) return 'PERMISSION_DENIED: this identity cannot read the property. Add its email as Viewer under GA4 Admin > Property access management. ' + msg;
  if (code === 5 || /NOT_FOUND/i.test(msg)) return 'NOT_FOUND: the property id does not exist or is not visible to this identity.';
  if (code === 3 || /INVALID_ARGUMENT/i.test(msg)) return 'INVALID_ARGUMENT: check the numeric property id. ' + msg;
  if (code === 8 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) return 'QUOTA: Data API quota exhausted for this property; wait for the hourly or daily reset. ' + msg;
  if (code === 16 || /UNAUTHENTICATED/i.test(msg)) return 'UNAUTHENTICATED: credentials rejected; re-authenticate.';
  return 'ERROR: ' + msg;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.errors.length) { console.error(args.errors.join('\n')); process.exit(2); }
  let BetaAnalyticsDataClient;
  try { ({ BetaAnalyticsDataClient } = await import('@google-analytics/data')); }
  catch { console.error('Missing dependency. Run: npm install --prefix ops/analytics/ga4'); process.exit(2); }
  const client = new BetaAnalyticsDataClient();
  const dateRanges = [{ startDate: args.days + 'daysAgo', endDate: 'today' }];
  if (!args.json) console.log(`GA4 property ${args.property}, last ${args.days} days (property time zone)\n`);
  const out = {};
  let quota;
  for (const report of REPORTS) {
    let res;
    try {
      [res] = await client.runReport({
        property: 'properties/' + args.property, dateRanges,
        dimensions: report.dimensions.map(name => ({ name })), metrics: report.metrics.map(name => ({ name })),
        ...(report.dimensions.length ? { orderBys: [{ metric: { metricName: report.metrics[0] }, desc: true }], limit: report.limit } : {}),
        returnPropertyQuota: true
      });
    } catch (e) {
      console.error(`${report.title}: ${explainError(e)}`);
      process.exit(1);
    }
    const t = toTable(report, res);
    out[report.title] = t;
    quota = res.propertyQuota || quota;
    if (!args.json) console.log(report.title + '\n' + render(t) + '\n');
  }
  if (args.json) console.log(JSON.stringify(out, null, 2));
  const d = quota?.tokensPerDay;
  if (d && !args.json) console.log(`Quota (this property, standard tier): ${d.consumed} tokens used now, ${d.remaining} left today.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
