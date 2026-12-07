'use strict';
// GV-REC-V2 team-only activation. V2 runs for a search only when the request carries a production Cognito access
// token that the backend itself verifies (RS256 signature against the pool's keys, issuer, client, scope, expiry:
// production-cognito-auth.verifyAccessToken) AND the token's account is on the team allowlist. Nothing the browser
// says about itself (a header, a parameter, a flag) can turn V2 on; a missing, invalid or expired token, an account
// not on the list, or any verification error simply leaves the search on the global setting (PLANNER_V2, off).
//   PLANNER_V2_TEAM_MODE   off (default) | shadow | on   what a verified team account gets
//   PLANNER_V2_TEAM_SUBS   comma-separated allowlist: sha256 hex of each team account's Cognito `sub`
//                          (`node ops/planner-v2/team-sub-hash.cjs <sub>`); plain subs are not accepted, so the
//                          setting never lists account ids.
//   NUITEE_V1_COHORT_SUBS  GV-V54, default empty: sha256 hex of accounts in the isolated V1 hotel-verification cohort.
//                          Such an account (when not on the team list) stays on V1, and the Nuitee reliability controls
//                          (NUITEE_EARLY_STAYS, NUITEE_STAY_GRACE_MS) apply to its searches, labelled cohort 'nuitee-v1'.
// Verification is bounded (PLANNER_V2_TEAM_VERIFY_MS, default 1,500 ms) and never fails the search.
const crypto = require('node:crypto');
const MODES = new Set(['shadow', 'on']);
const hashSub = sub => crypto.createHash('sha256').update(String(sub).trim()).digest('hex');
const allowlist = env => new Set(String(env.PLANNER_V2_TEAM_SUBS || '').split(',').map(s => s.trim().toLowerCase()).filter(s => /^[0-9a-f]{64}$/.test(s)));
const cohortList = env => new Set(String(env.NUITEE_V1_COHORT_SUBS || '').split(',').map(s => s.trim().toLowerCase()).filter(s => /^[0-9a-f]{64}$/.test(s)));
const teamMode = env => { const m = String(env.PLANNER_V2_TEAM_MODE || '').trim().toLowerCase(); return MODES.has(m) ? m : null; };
const hasBearer = event => /^bearer\s+\S+/i.test(String(event?.headers?.authorization || event?.headers?.Authorization || ''));

async function teamModeFor(event, { env = process.env, verify = null } = {}) {
  const mode = teamMode(env), list = allowlist(env), cohort = cohortList(env);
  const teamPossible = !!mode && list.size > 0;
  if ((!teamPossible && !cohort.size) || !hasBearer(event)) return { mode: null, reason: !mode && !cohort.size ? 'team-mode-off' : !list.size && !cohort.size ? 'no-allowlist' : 'no-token' };
  const check = verify || (e => require('../../accounts/auth/production-cognito-auth').verifyAccessToken(e));
  const ms = Math.min(5000, Math.max(200, Number(env.PLANNER_V2_TEAM_VERIFY_MS) || 1500));
  let timer;
  try {
    const principal = await Promise.race([Promise.resolve().then(() => check(event)), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('team-verify-timeout')), ms); })]);
    const h = principal?.sub ? hashSub(principal.sub) : null;
    if (h && teamPossible && list.has(h)) return { mode, reason: 'team', subHash: h.slice(0, 12) };
    if (h && cohort.has(h)) return { mode: null, reason: 'nuitee-v1-cohort', nuiteeV1Cohort: true };
    return { mode: null, reason: 'not-team' };
  } catch (e) { return { mode: null, reason: 'token-rejected:' + String(e?.code || e?.message || e).slice(0, 60) }; }
  finally { clearTimeout(timer); }
}

module.exports = { teamModeFor, hashSub, allowlist, teamMode, cohortList };
