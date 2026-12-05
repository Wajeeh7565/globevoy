'use strict';
// GV-SERPAPI-V2: the SerpApi key comes from AWS Secrets Manager only (SERPAPI_SECRET_ID), like Nuitee's
// (NUITEE_SECRET_ID). A key placed directly in the Lambda configuration (SERPAPI_API_KEY) is refused by the client.
// The secret may be a plain string or JSON with "apiKey" (or "SERPAPI_API_KEY"). The value is cached per instance for
// SERPAPI_SECRET_CACHE_MS (default 1 h); it is never logged, returned in results or written anywhere.
// Never throws: a missing, unreadable or invalid secret returns '' and the client refuses with serpapi-no-key.
const DEFAULT_REGION = 'us-east-2';
let cache = null; // { secretId, key, until }
let sdk = null, client = null;

const clean = v => String(v ?? '').trim();
function parse(value) {
  const text = clean(value);
  if (!text) return '';
  if (text.startsWith('{')) {
    try { const j = JSON.parse(text); return clean(j.apiKey || j.SERPAPI_API_KEY); } catch (_) { return ''; }
  }
  return /^[A-Za-z0-9_-]{16,128}$/.test(text) ? text : '';
}

async function getSerpApiKey(env = process.env, options = {}) {
  const secretId = clean(env.SERPAPI_SECRET_ID);
  if (!/^[A-Za-z0-9/_+=.@:-]{1,512}$/.test(secretId)) return '';
  const now = (options.clock || Date.now)();
  if (!options.getSecretValue && cache && cache.secretId === secretId && now < cache.until) return cache.key;
  try {
    let value;
    if (typeof options.getSecretValue === 'function') value = await options.getSecretValue(secretId);
    else {
      sdk ||= require('@aws-sdk/client-secrets-manager');
      client ||= new sdk.SecretsManagerClient({ region: clean(env.AWS_REGION || env.AWS_DEFAULT_REGION) || DEFAULT_REGION });
      const r = await client.send(new sdk.GetSecretValueCommand({ SecretId: secretId }));
      value = r?.SecretString || (r?.SecretBinary ? Buffer.from(r.SecretBinary).toString('utf8') : '');
    }
    const key = parse(value);
    if (!key) return '';
    const ttl = Number(env.SERPAPI_SECRET_CACHE_MS) > 0 ? Math.min(Number(env.SERPAPI_SECRET_CACHE_MS), 6 * 3600000) : 3600000;
    cache = { secretId, key, until: now + ttl };
    return key;
  } catch (_) { return ''; }
}

module.exports = { getSerpApiKey, _internal: { parse, reset: () => { cache = null; } } };
