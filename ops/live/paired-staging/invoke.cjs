'use strict';
// Signed call to one published version of globevoy-recommendations-staging. Never the public address, never production.
const https = require('node:https'), crypto = require('node:crypto'), { execSync } = require('node:child_process');
let K = null; // the sign-in token lasts about 15 minutes, so it is read again when it is close to its end
const token = () => { if (!K || (K.Expiration && Date.parse(K.Expiration) - Date.now() < 4 * 60000)) K = JSON.parse(execSync('aws configure export-credentials --format process').toString()); };
const agent = new https.Agent({ keepAlive: true });
const hm = (k, d, e) => crypto.createHmac('sha256', k).update(d).digest(e), sha = d => crypto.createHash('sha256').update(d).digest('hex');
function invoke(version, payload) {
  if (!/^\d+$/.test(String(version))) throw Error('a published version number is required'); token();
  return new Promise((ok, bad) => {
    const host = 'lambda.us-east-2.amazonaws.com', p = '/2015-03-31/functions/globevoy-recommendations-staging/invocations', qs = 'Qualifier=' + version, d = new Date().toISOString().replace(/[-:]|\.\d+/g, ''), day = d.slice(0, 8);
    const h = { host, 'x-amz-date': d, ...(K.SessionToken ? { 'x-amz-security-token': K.SessionToken } : {}) }, names = Object.keys(h).sort(), signed = names.join(';'), scope = day + '/us-east-2/lambda/aws4_request';
    const canon = ['POST', p, qs, names.map(n => n + ':' + h[n] + '\n').join(''), signed, sha(payload)].join('\n');
    const sig = hm(hm(hm(hm(hm('AWS4' + K.SecretAccessKey, day), 'us-east-2'), 'lambda'), 'aws4_request'), ['AWS4-HMAC-SHA256', d, scope, sha(canon)].join('\n'), 'hex');
    const r = https.request({ host, path: p + '?' + qs, method: 'POST', agent, headers: { ...h, 'content-length': Buffer.byteLength(payload), authorization: `AWS4-HMAC-SHA256 Credential=${K.AccessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${sig}` } },
      x => { let b = ''; x.on('data', c => b += c); x.on('end', () => ok({ status: x.statusCode, err: x.headers['x-amz-function-error'], body: b })); });
    r.setTimeout(190000, () => r.destroy(Error('timeout'))); r.on('error', bad); r.end(payload);
  });
}
module.exports = { invoke, token };
