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
const enabled = (env = process.env) => on(env.PUBLIC_V2_SERVING);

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

function policy(env) {
  const serving = servingPolicy(env);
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

async function reserveAdmission({ config, network, subject, dynamo, clock }) {
  const now = clock();
  const minute = Math.floor(now / MINUTE) * MINUTE;
  const day = Math.floor(now / DAY) * DAY;
  const rows = subject ? [update(config.table, 'account#' + digest(subject), minute, minute + MINUTE, 4)] : [
    update(config.table, 'daily', day, day + DAY, config.daily),
    update(config.table, 'network#' + digest(network), minute, minute + MINUTE, 6)
  ];
  try {
    await client({ dynamo }).send(cmd('TransactWriteItemsCommand', { ClientRequestToken: randomUUID(), TransactItems: rows }),
      { abortSignal: AbortSignal.timeout(1500) });
    return clock() < minute + MINUTE ? 200 : 429;
  } catch (error) {
    return error?.CancellationReasons?.some(reason => reason.Code === 'ConditionalCheckFailed') ? 429 : 503;
  }
}

async function admit(event, { env = process.env, dynamo, verify = verifyAccessToken, clock = Date.now } = {}) {
  const config = policy(env);
  if (!config) return { status: 503 };
  // Use the AWS Function URL context. Client headers and browser IDs do not control admission identity.
  const network = networkAddress(event.requestContext?.http?.sourceIp);
  if (!network) return { status: 503 };
  const authorization = Object.entries(event.headers || {}).find(([key]) => key.toLowerCase() === 'authorization')?.[1];
  const status = await reserveAdmission({ config, network, dynamo, clock });
  if (status !== 200) return { status };
  let principal = null;
  if (authorization != null) {
    if (typeof authorization !== 'string' || !/^Bearer [^ ,]{1,8192}$/i.test(authorization)) return { status: 401 };
    try { principal = await verify(event); } catch (_) { return { status: 401 }; }
    if (!principal?.sub || typeof principal.sub !== 'string') return { status: 401 };
    const accountStatus = await reserveAdmission({ config, subject: principal.sub, dynamo, clock });
    if (accountStatus !== 200) return { status: accountStatus };
  }
  const team = await teamModeFor(event, { env, verify: async () => principal });
  return { status, team, budget: config.budget, audience: principal ? 'member' : 'guest' };
}

module.exports = { MAX_SENDS, enabled, admit, policy, servingPolicy, publicRequest, issueBookingEvidence, finishPublicResult, serveAdmitted };
