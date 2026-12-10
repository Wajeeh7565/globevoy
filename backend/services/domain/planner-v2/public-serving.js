'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { isIP } = require('node:net');
const { client, cmd } = require('../fare-map/fare-map-store')._internal;
const { verificationBudget } = require('../live-fares/verification-session');
const { verifyAccessToken } = require('../../accounts/auth/production-cognito-auth');
const { teamModeFor } = require('./team-access');
const ignav = require('../../providers/flights/ignav/ignav-quota');
const nuitee = require('../../providers/stays/nuitee/nuitee-quota');

const MAX_SENDS = 20;
const MINUTE = 60_000;
const DAY = 86_400_000;
const digest = value => createHash('sha256').update(value).digest('hex');
const on = value => String(value || '').trim().toLowerCase() === 'on';
const MAX_ALLOCATION_MS = 7 * DAY;

// The public V2 allocation is time-boxed: PUBLIC_V2_ALLOCATION_EXPIRES_AT must be a valid UTC time at most seven days
// ahead. Missing, invalid, too distant or past: public V2 is off and every search is served by V55, as before
// activation. Renewal is a new owner-approved expiry.
function allocationExpiry(env, now) {
  const raw = String(env.PUBLIC_V2_ALLOCATION_EXPIRES_AT || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(raw)) return null;
  const at = Date.parse(raw);
  return Number.isFinite(at) && at > now && at - now <= MAX_ALLOCATION_MS ? at : null;
}
const enabled = (env = process.env, now = Date.now()) => on(env.PUBLIC_V2_SERVING) && allocationExpiry(env, now) != null;

// What a public search needs to run (verification budget, booking-evidence signing, durable provider quotas),
// apart from the admission counters. Offline acceptance uses this to serve without public admission.
function servingPolicy(env) {
  const budget = verificationBudget(env);
  if (!budget || budget.sends > MAX_SENDS ||
      !(env.BOOKING_EVIDENCE_SIGNING_KEY || env.IGNAV_API_KEY) ||
      env.IGNAV_QUOTA_ENABLED !== 'on' || !ignav._internal.config(env) ||
      env.NUITEE_QUOTA_ENABLED !== 'on' || !nuitee.config(env)) return null;
  return { budget };
}

function policy(env, now = Date.now()) {
  const serving = servingPolicy(env);
  if (allocationExpiry(env, now) == null) return null;
  const table = String(env.PUBLIC_V2_ADMISSION_TABLE || env.IGNAV_CONTROL_TABLE || '');
  const daily = Number(env.PUBLIC_V2_REQUESTS_PER_DAY);
  if (!serving || !/^[a-zA-Z0-9_.-]{3,255}$/.test(table) ||
      !/^\d{1,5}$/.test(String(env.PUBLIC_V2_REQUESTS_PER_DAY ?? '')) || daily < 1) return null;
  return { budget: serving.budget, table, daily };
}

// Booking evidence for every pooled tour (all lanes). Unchanged from the Lambda route.
function issueBookingEvidence(result, issue) {
  if (result?.poolMode) for (const tour of new Set([result.tour, ...(result.tours || [])])) {
    const token = issue(tour);
    if (token) tour.bookingEvidence = token;
  }
  return result;
}

// The public V2 serving lane after admission, in three steps the Function URL route and the acceptance campaign
// share: the search request, booking evidence, and the public result filter. `admission` is
// { audience: 'guest' | 'member', budget, team? }.
function publicRequest(admission, contract) {
  const team = admission.team || {};
  return {
    query: { pool: '1', poolShow: admission.audience === 'member' ? '3' : '1' },
    options: {
      publicV2: { audience: admission.audience, portfolio: contract },
      plannerV2Mode: team.nuiteeV1Cohort ? 'off' : 'on',
      liveCheckMaxSends: admission.budget.sends
    }
  };
}

function finishPublicResult(result, admission, contract) {
  const verified = (result.tours || []).filter(tour => tour.bookingEvidence);
  const hasBalanced = verified.some(tour => tour.portfolioRole === 'balanced-experience');
  result.tours = verified.filter(tour => hasBalanced || !['comfort-upgrade', 'maximum-adventure'].includes(tour.portfolioRole));
  result.tour = result.tours[0] || null;
  if (!result.tour && !result.noTrip) result.noTrip = {
    title: 'We could not confirm live prices just now',
    message: 'Please try again in a few minutes or pick another month.', retry: true
  };
  result.publicV2 = { audience: admission.audience, portfolio: contract };
  return result;
}

async function serveAdmitted({ query, admission, contract, getGeneratedTour, options = {}, issueEvidence }) {
  const request = publicRequest(admission, contract);
  const result = await getGeneratedTour({ ...query, ...request.query }, { ...options, ...request.options });
  return finishPublicResult(issueBookingEvidence(result, issueEvidence), admission, contract);
}

function networkAddress(sourceIp) {
  const address = String(sourceIp || '');
  if (isIP(address) === 4) return address;
  if (isIP(address) !== 6 || address.includes('%')) return null;
  const canonical = new URL('http://[' + address + ']').hostname.slice(1, -1);
  if (canonical.startsWith('::ffff:')) {
    const groups = canonical.slice(7).split(':').map(group => parseInt(group, 16));
    if (groups.length === 2) return groups.flatMap(group => [group >>> 8, group & 255]).join('.');
  }
  const [left, right] = canonical.split('::');
  const first = left ? left.split(':') : [];
  const last = right ? right.split(':') : [];
  return first.concat(Array(Math.max(0, 8 - first.length - last.length)).fill('0'), last).slice(0, 4).join(':');
}

function update(TableName, key, start, end, limit) {
  return { Update: {
    TableName, Key: { pk: { S: 'GVV2#' + key }, sk: { S: String(start) } },
    UpdateExpression: 'SET #ttl = :ttl ADD #used :one',
    ConditionExpression: 'attribute_not_exists(#used) OR (#used >= :zero AND #used < :limit)',
    ExpressionAttributeNames: { '#ttl': 'ttl', '#used': 'used' },
    ExpressionAttributeValues: { ':one': { N: '1' }, ':zero': { N: '0' },
      ':ttl': { N: String(Math.floor((end + DAY) / 1000)) }, ':limit': { N: String(limit) } }
  } };
}

// One conditional transaction over the given counter rows: 200 when all had room, 429 when one was full,
// 503 when the store failed (fail closed).
async function reserve(rows, { dynamo, clock, deadline }) {
  try {
    await client({ dynamo }).send(cmd('TransactWriteItemsCommand', { ClientRequestToken: randomUUID(), TransactItems: rows }),
      { abortSignal: AbortSignal.timeout(1500) });
    return deadline == null || clock() < deadline ? 200 : 429;
  } catch (error) {
    return error?.CancellationReasons?.some(reason => reason.Code === 'ConditionalCheckFailed') ? 429 : 503;
  }
}

// Abuse protection for every search while public V2 is enabled, including V55 fallback: six a minute per IPv4
// address or IPv6 /64, and four a minute per verified account.
function rateLimit({ config, network, subject, dynamo, clock }) {
  const minute = Math.floor(clock() / MINUTE) * MINUTE;
  const row = subject ? update(config.table, 'account#' + digest(subject), minute, minute + MINUTE, 4)
    : update(config.table, 'network#' + digest(network), minute, minute + MINUTE, 6);
  return reserve([row], { dynamo, clock, deadline: minute + MINUTE });
}

// The public V2 daily allocation (UTC day). It is taken last, only by a search that passed every other check, so a
// rejected request never uses it. When it is full the search falls back to V55; it is not rejected.
function allocate({ config, dynamo, clock }) {
  const day = Math.floor(clock() / DAY) * DAY;
  return reserve([update(config.table, 'daily', day, day + DAY, config.daily)], { dynamo, clock });
}

async function admit(event, { env = process.env, dynamo, verify = verifyAccessToken, clock = Date.now } = {}) {
  const config = policy(env, clock());
  if (!config) return { status: 503 };
  // Use the AWS Function URL context. Client headers and browser IDs do not control admission identity.
  const network = networkAddress(event.requestContext?.http?.sourceIp);
  if (!network) return { status: 503 };
  const authorization = Object.entries(event.headers || {}).find(([key]) => key.toLowerCase() === 'authorization')?.[1];
  const status = await rateLimit({ config, network, dynamo, clock });
  if (status !== 200) return { status };
  let principal = null;
  if (authorization != null) {
    if (typeof authorization !== 'string' || !/^Bearer [^ ,]{1,8192}$/i.test(authorization)) return { status: 401 };
    try { principal = await verify(event); } catch (_) { return { status: 401 }; }
    if (!principal?.sub || typeof principal.sub !== 'string') return { status: 401 };
    const accountStatus = await rateLimit({ config, subject: principal.sub, dynamo, clock });
    if (accountStatus !== 200) return { status: accountStatus };
  }
  const team = await teamModeFor(event, { env, verify: async () => principal });
  const audience = principal ? 'member' : 'guest';
  const allocation = await allocate({ config, dynamo, clock });
  if (allocation === 503) return { status: 503 };
  if (allocation === 429) return { status: 200, fallback: 'v55', reason: 'public-v2-daily-allocation-exhausted', team, audience };
  return { status, team, budget: config.budget, audience };
}

module.exports = { MAX_SENDS, MAX_ALLOCATION_MS, allocationExpiry, enabled, admit, policy, servingPolicy, publicRequest, issueBookingEvidence, finishPublicResult, serveAdmitted };
