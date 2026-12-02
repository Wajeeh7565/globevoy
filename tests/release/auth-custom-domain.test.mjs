// GV-AUTH-001: Hosted UI on https://auth.globevoy.com (custom Cognito domain), prefix domain kept
// as the approved fallback. Same pool, client, issuer, OAuth code flow + PKCE. Offline only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { approvedFrontend, approvedAuthDomains, productionPolicySource, CUSTOM_AUTH_DOMAIN, PREFIX_AUTH_DOMAIN } from '../../ops/release/production-frontend-policy.mjs';
const require = createRequire(import.meta.url);
const policy = require('../../frontend/runtime/environment-policy.js');
const source = p => fs.readFileSync(p, 'utf8');

const release = domain => ({ environment: 'production', target: 'globevoy.com', apiBaseUrl: approvedFrontend.apiBaseUrl,
  reactEnabled: true, accountsEnabled: true, auth: { ...approvedFrontend.auth, domainBaseUrl: domain } });

function classicWith(rel, origin = 'https://globevoy.com') {
  const store = new Map();
  const window = { location: { origin, pathname: '/', search: '', hash: '', href: origin + '/' }, GLOBEVOY_PRODUCTION_RELEASE: rel,
    sessionStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) } };
  const ctx = vm.createContext({ window, URL, URLSearchParams, console, Date, TextEncoder, crypto: globalThis.crypto, btoa, atob,
    document: { readyState: 'loading', addEventListener() {} }, fetch() { throw Error('Unexpected network call'); } });
  vm.runInContext(productionPolicySource(rel), ctx);
  for (const p of ['runtime/config.js', 'runtime/auth-config-705b-r3.js', 'scripts/auth-session-705b-r3.js']) vm.runInContext(source('frontend/' + p), ctx);
  return ctx.window;
}

test('approved production login domains: custom first, prefix fallback; identifiers unchanged', () => {
  assert.equal(approvedFrontend.auth.domainBaseUrl, 'https://auth.globevoy.com');
  assert.deepEqual([...approvedAuthDomains], [CUSTOM_AUTH_DOMAIN, PREFIX_AUTH_DOMAIN]);
  assert.equal(PREFIX_AUTH_DOMAIN, 'https://globevoy-prod-083409.auth.us-east-2.amazoncognito.com');
  assert.equal(approvedFrontend.auth.issuer, 'https://cognito-idp.us-east-2.amazonaws.com/' + approvedFrontend.auth.userPoolId, 'JWT issuer is the pool, not the domain');
});

test('release policy accepts only the two approved domains', () => {
  for (const d of approvedAuthDomains) assert.doesNotThrow(() => productionPolicySource(release(d)), d);
  for (const bad of ['https://auth.globevoy.com.evil.example', 'http://auth.globevoy.com', 'https://auth.globevoy.com/', 'https://login.globevoy.com',
    'https://other.auth.us-east-2.amazoncognito.com', policy.stagingAuth.domainBaseUrl]) {
    assert.throws(() => productionPolicySource(release(bad)), /approved|staging/, bad);
  }
  assert.throws(() => productionPolicySource({ ...release(CUSTOM_AUTH_DOMAIN), auth: { ...release(CUSTOM_AUTH_DOMAIN).auth, issuer: 'https://auth.globevoy.com' } }), /approved/);
});

test('browser policy: custom domain enables accounts; look-alike hosts fail closed', () => {
  const ok = classicWith(release(CUSTOM_AUTH_DOMAIN));
  assert.equal(ok.GLOBEVOY_PUBLIC_ENVIRONMENT.accountsEnabled, true);
  const cfg = ok.GLOBEVOY_AUTH_CONFIG;
  assert.equal(cfg.authorizeEndpoint, 'https://auth.globevoy.com/oauth2/authorize');
  assert.equal(cfg.tokenEndpoint, 'https://auth.globevoy.com/oauth2/token');
  assert.equal(cfg.logoutEndpoint, 'https://auth.globevoy.com/logout');
  assert.equal(cfg.callbackUrl, 'https://globevoy.com/auth-callback.html', 'callback unchanged');
  assert.equal(cfg.logoutUrl, 'https://globevoy.com/index.html', 'logout redirect unchanged');
  assert.equal(cfg.clientId, approvedFrontend.auth.clientId);
  const www = classicWith(release(CUSTOM_AUTH_DOMAIN), 'https://www.globevoy.com').GLOBEVOY_AUTH_CONFIG;
  assert.equal(www.callbackUrl, 'https://www.globevoy.com/auth-callback.html');
  const fallback = classicWith(release(PREFIX_AUTH_DOMAIN)).GLOBEVOY_AUTH_CONFIG;
  assert.equal(fallback.authorizeEndpoint, PREFIX_AUTH_DOMAIN + '/oauth2/authorize');

  // The shared browser policy (not only the packager) rejects look-alike hosts.
  const lookAlike = { ...release(CUSTOM_AUTH_DOMAIN), auth: { ...release(CUSTOM_AUTH_DOMAIN).auth, domainBaseUrl: 'https://auth.globevoy.com.evil.example' } };
  const ctx = vm.createContext({ window: { location: { origin: 'https://globevoy.com' }, GLOBEVOY_PRODUCTION_RELEASE: lookAlike }, URL, console });
  vm.runInContext(source('frontend/runtime/environment-policy.js'), ctx);
  assert.equal(ctx.window.GLOBEVOY_ENVIRONMENT_POLICY.resolve('https://globevoy.com').accountsEnabled, false);
});

test('sign-in keeps the OAuth authorization code flow with PKCE (S256) on the custom domain', async () => {
  const w = classicWith(release(CUSTOM_AUTH_DOMAIN));
  const src = source('frontend/scripts/auth-session-705b-r3.js');
  assert.match(src, /code_challenge_method['"]?\s*[,:]\s*['"]S256/);
  assert.match(src, /response_type['"]?\s*[,:]\s*['"]code/);
  assert.ok(!/response_type['"]?\s*[,:]\s*['"]token/.test(src), 'no implicit flow');
  assert.equal(new URL(w.GLOBEVOY_AUTH_CONFIG.authorizeEndpoint).origin, 'https://auth.globevoy.com');
});
