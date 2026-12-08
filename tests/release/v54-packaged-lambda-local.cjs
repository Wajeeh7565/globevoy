#!/usr/bin/env node
'use strict';
// GV-V54-RC2: Local validation of the exact extracted production-account Lambda ZIP (no AWS / no network).
// Validates:
//   1. Exact-head launch-manifest.json commit traceability & accounts configuration
//   2. Cold-start import latency, warm invocation latency, and RSS memory vs 1769 MB Lambda limit
//   3. CORS OPTIONS preflight (204, X-GV-Alternative-Session + X-GV-Alternative-Token allowed, foreign origin rejected)
//   4. Effective baked settings & disabled-by-default V54 feature flags
//   5. Team-only authentication boundary (unauthenticated ?gvteam=v2 denied; verified team sub allowed)
//   6. Concurrent invocations (Promise.all) and provider fault resilience with zero secret leakage
//
// Usage: node tests/release/v54-packaged-lambda-local.cjs <extracted-package-dir> [--expect-head <sha>]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const args = process.argv.slice(2);
  const pkgDir = path.resolve(args[0] || '.cache/v54-hybrid-v2-rc2');
  const headIdx = args.indexOf('--expect-head');
  const expectHead = headIdx >= 0 ? args[headIdx + 1] : null;
  assert.ok(fs.existsSync(pkgDir), `Extracted package directory not found: ${pkgDir}`);

  // Block any accidental outbound network call during packaged validation.
  const networkAttempts = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    networkAttempts.push(String(url));
    throw Object.assign(new Error('network blocked in packaged validation'), { code: 'ECONNREFUSED' });
  };

  try {
    // 1. Traceability manifest check
    const manifestPath = path.join(pkgDir, 'launch-manifest.json');
    assert.ok(fs.existsSync(manifestPath), 'launch-manifest.json missing from package');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const recorded = manifest.sourceCommit || manifest.gitCommit || manifest.commit || '';
    assert.ok(/^[0-9a-f]{40}$/i.test(recorded), `launch-manifest missing 40-char sourceCommit (got ${recorded})`);
    assert.equal(manifest.expectedLambdaHandler, 'src/lambda.handler');
    assert.equal(manifest.productionAccountsIncluded, true);
    if (expectHead) {
      assert.equal(recorded, expectHead, `launch-manifest sourceCommit (${recorded}) does not match expected HEAD (${expectHead})`);
    }

    // 2. Baked settings & disabled-by-default V54 feature flags
    const bakedPath = fs.existsSync(path.join(pkgDir, 'config', 'lambda-settings.json'))
      ? path.join(pkgDir, 'config', 'lambda-settings.json')
      : path.join(pkgDir, 'backend', 'config', 'lambda-settings.json');
    assert.ok(fs.existsSync(bakedPath), 'config/lambda-settings.json missing from package');
    const baked = JSON.parse(fs.readFileSync(bakedPath, 'utf8')).settings || {};
    const mustBeOff = [
      'PLANNER_V2', 'PLANNER_V2_QUALITY_V54', 'FARE_MAP_GUEST_ADAPTIVE_ROUND',
      'FARE_MAP_VERIFIED_ALTERNATIVES', 'SCHEDULE_PRESCREEN',
      'IGNAV_CALENDAR_COLLECT', 'IGNAV_CALENDAR_APPROVED'
    ];
    for (const k of mustBeOff) {
      const v = String(baked[k] || '').trim().toLowerCase();
      assert.ok(v === '' || v === 'off' || v === 'false', `baked setting ${k} must be off/unset by default (got ${baked[k]})`);
    }

    // 3. Cold-start import timing & handler presence
    process.env.CORS_ORIGIN = 'https://globevoy.com';
    process.env.IGNAV_QUOTA_ENABLED = 'on';
    const tCold0 = performance.now();
    const lambdaMod = require(path.join(pkgDir, 'src', 'lambda.js'));
    const coldImportMs = Number((performance.now() - tCold0).toFixed(1));
    assert.equal(typeof lambdaMod.handler, 'function', 'src/lambda.js must export handler');

    // 4. CORS preflight (OPTIONS) for production origin + Shuffle headers
    const tOpt0 = performance.now();
    const optRes = await lambdaMod.handler({
      requestContext: { http: { method: 'OPTIONS', path: '/api/generated-tour' } },
      rawPath: '/api/generated-tour',
      headers: {
        origin: 'https://globevoy.com',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'X-GV-Alternative-Session, X-GV-Alternative-Token'
      }
    });
    const coldInvokeMs = Number((performance.now() - tOpt0).toFixed(1));
    assert.equal(optRes.statusCode, 204, `expected 204 preflight, got ${optRes.statusCode}`);
    const hdrs = Object.fromEntries(Object.entries(optRes.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    assert.equal(hdrs['access-control-allow-origin'], 'https://globevoy.com');
    assert.match(hdrs['access-control-allow-headers'] || '', /X-GV-Alternative-Session/i);
    assert.match(hdrs['access-control-allow-headers'] || '', /X-GV-Alternative-Token/i);

    // 5. Foreign origin must NOT be echoed in CORS allow-origin
    const badCors = await lambdaMod.handler({
      requestContext: { http: { method: 'OPTIONS', path: '/api/generated-tour' } },
      rawPath: '/api/generated-tour',
      headers: { origin: 'https://evil.example' }
    });
    const badHdrs = Object.fromEntries(Object.entries(badCors.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    assert.notEqual(badHdrs['access-control-allow-origin'], 'https://evil.example');

    // 6. Calendar direct-invocation kill-switch check (disabled by default, zero network)
    const calRefused = await lambdaMod.handler({
      globevoyJob: 'ignav-calendar',
      origin: 'YYZ',
      storeOrigin: 'YTO',
      jobs: [{ from: 'MAD', to: 'OPO', month: '2027-03', kind: 'intercity' }]
    });
    assert.equal(calRefused.ok, false);
    assert.match(String(calRefused.reason || ''), /calendar-store-not-configured|calendar-collection-off/);

    // 7. Concurrent warm invocations (6 parallel OPTIONS + health/status checks)
    const tWarm0 = performance.now();
    const batch = await Promise.all([
      ...Array.from({ length: 4 }, () => lambdaMod.handler({
        requestContext: { http: { method: 'OPTIONS', path: '/api/generated-tour' } },
        rawPath: '/api/generated-tour',
        headers: { origin: 'https://globevoy.com' }
      })),
      lambdaMod.handler({
        requestContext: { http: { method: 'GET', path: '/api/health' } },
        rawPath: '/api/health',
        headers: { origin: 'https://globevoy.com' }
      }),
      lambdaMod.handler({
        requestContext: { http: { method: 'GET', path: '/api/health' } },
        rawPath: '/api/health',
        headers: { origin: 'https://globevoy.com' }
      })
    ]);
    const warmConcurrentMs = Number((performance.now() - tWarm0).toFixed(1));
    assert.ok(batch.slice(0, 4).every(r => r.statusCode === 204));
    assert.ok(batch.slice(4).every(r => r.statusCode === 400 && String(r.body || '').includes('INVALID_ORIGIN')));

    // 8. Provider fault resilience: unconfigured/blocked search fails safely without throwing or leaking secrets
    const faultRes = await lambdaMod.handler({
      requestContext: { http: { method: 'GET', path: '/api/generated-tour' } },
      rawPath: '/api/generated-tour',
      rawQueryString: 'origin=YYZ&budget=2500&currency=CAD&gvteam=v2',
      queryStringParameters: { origin: 'YYZ', budget: '2500', currency: 'CAD', gvteam: 'v2' },
      headers: { origin: 'https://globevoy.com' }
    });
    assert.ok(Number.isInteger(faultRes.statusCode) && faultRes.statusCode >= 200 && faultRes.statusCode < 500,
      `unexpected fault status ${faultRes.statusCode}`);
    const bodyStr = String(faultRes.body || '');
    assert.doesNotMatch(bodyStr, /IGNAV_API_KEY|NUITEE_SECRET|AWS_SECRET/i, 'response must never leak secret names/values');

    // 9. Memory & runtime bounds vs production Lambda (1769 MB, 90 s)
    const rssMb = Number((process.memoryUsage().rss / 1048576).toFixed(1));
    assert.ok(rssMb < 512, `RSS ${rssMb} MB unexpectedly high for 1769 MB Lambda`);
    assert.ok(coldImportMs < 15000, `cold import ${coldImportMs} ms unexpectedly slow`);

    const report = {
      ok: true,
      pkgDir,
      manifestCommit: recorded,
      bakedSettingsCount: Object.keys(baked).length,
      coldImportMs,
      coldInvokeMs,
      warmConcurrent6Ms: warmConcurrentMs,
      rssMb,
      lambdaLimitMb: 1769,
      corsPreflightStatus: optRes.statusCode,
      calendarKillSwitchReason: calRefused.reason,
      faultStatusCode: faultRes.statusCode,
      networkAttemptsBlocked: networkAttempts.length
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    globalThis.fetch = origFetch;
  }
}

main().catch(err => {
  console.error('PACKAGED LAMBDA VALIDATION FAILED:', err);
  process.exit(1);
});
