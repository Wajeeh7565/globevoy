'use strict';
// GV-ANALYTICS-EMAIL: server-side email lookup for the analytics Users row.
//
// Called only after the production access token was verified (RS256 + issuer + client +
// scope), for that token's own user. Reads the user's `email` and `email_verified`
// attributes from Cognito (AdminGetUser) with the Lambda's IAM role; nothing comes from
// the browser. Needs cognito-idp:AdminGetUser on the production pool (not granted yet).
const auth = require('../accounts/auth/production-cognito-auth');

let cip;
async function lookupVerifiedEmail(token, { accountConfig, region = process.env.AWS_REGION || 'us-east-2', timeoutMs = 600, sdk } = {}) {
  const cfg = auth.config(accountConfig);
  if (!cfg || !token || typeof token.sub !== 'string') return null;
  const lib = sdk || require('@aws-sdk/client-cognito-identity-provider');
  if (sdk) cip = new lib.CognitoIdentityProviderClient({ region, maxAttempts: 1 });
  else cip ||= new lib.CognitoIdentityProviderClient({ region, maxAttempts: 1 });
  const controller = new AbortController(), t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await cip.send(new lib.AdminGetUserCommand({ UserPoolId: cfg.pool, Username: token.username || token.sub }), { abortSignal: controller.signal });
    const attr = Object.fromEntries((r.UserAttributes || []).map(a => [a.Name, a.Value]));
    // The record must be the same account the token was issued for.
    if (attr.sub !== token.sub) return null;
    return { email: attr.email || null, emailVerified: String(attr.email_verified) === 'true' };
  } finally { clearTimeout(t); }
}

module.exports = { lookupVerifiedEmail };
