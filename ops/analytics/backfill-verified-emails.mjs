#!/usr/bin/env node
// GV-ANALYTICS: backfill verified Cognito emails onto EXISTING analytics Users rows.
// Dry run by default; pass --apply to write. Reads the production pool (ListUsers), keys each
// sub with the analytics hash key (same HMAC as the Lambda), and adds the email only when
// Cognito marks it verified AND the row exists AND it has no email yet (conditional write).
// Never creates rows, never changes counters, never prints emails.
//   node ops/analytics/backfill-verified-emails.mjs [--apply]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const a = require('../../backend/services/analytics/analytics-v1.js');

export function backfillUpdate(table, userId, email, nowIso) {
  return { TableName: table, Key: { userId: { S: userId } },
    ConditionExpression: 'attribute_exists(userId) AND attribute_not_exists(email)',
    UpdateExpression: 'SET email = :e, emailSource = :s, emailUpdatedAt = :t',
    ExpressionAttributeValues: { ':e': { S: email }, ':s': { S: 'cognito-verified' }, ':t': { S: nowIso } } };
}

async function main(apply) {
  const { CognitoIdentityProviderClient, ListUsersCommand } = require('@aws-sdk/client-cognito-identity-provider');
  const { DynamoDBClient, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
  const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
  const account = require('../release/production-account-config.json');
  const region = 'us-east-2', table = process.env.GV_ANALYTICS_USERS_TABLE || 'globevoy-analytics-users';
  const sm = new SecretsManagerClient({ region });
  const secret = await sm.send(new GetSecretValueCommand({ SecretId: process.env.GV_ANALYTICS_SECRET_ID || 'globevoy/analytics-hash-key' }));
  const key = String(secret.SecretString || '').trim();
  if (key.length < 32) throw Error('analytics hash key too short');
  const cip = new CognitoIdentityProviderClient({ region }), ddb = new DynamoDBClient({ region });
  const n = { users: 0, unverified: 0, wouldUpdate: 0, updated: 0, alreadyHadEmailOrNoRow: 0 };
  let token;
  do {
    const r = await cip.send(new ListUsersCommand({ UserPoolId: account.pool, PaginationToken: token }));
    for (const u of r.Users || []) {
      n.users++;
      const at = Object.fromEntries((u.Attributes || []).map(x => [x.Name, x.Value]));
      const email = a._internal.verifiedEmail({ email: at.email, emailVerified: String(at.email_verified) === 'true' });
      if (!email || !at.sub) { n.unverified++; continue; }
      const cmd = backfillUpdate(table, a._internal.userIdFor(at.sub, key), email, new Date().toISOString());
      if (!apply) { n.wouldUpdate++; continue; }
      try { await ddb.send(new UpdateItemCommand(cmd)); n.updated++; }
      catch (e) { if (e.name === 'ConditionalCheckFailedException') n.alreadyHadEmailOrNoRow++; else throw e; }
    }
    token = r.PaginationToken;
  } while (token);
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...n }));
}

if (/backfill-verified-emails\.mjs$/.test(process.argv[1] || '')) {
  main(process.argv.includes('--apply')).catch(e => { console.error(e.name || 'Error', e.message); process.exit(1); });
}
