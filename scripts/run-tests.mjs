import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const groups = {
  demo: [['node', '--test', 'tests/backend/full-site-demo.test.cjs']],
  'demo-browser': [['node', '--test', 'tests/frontend/full-site-demo-browser.test.cjs'], ['node', '--test', 'tests/frontend/leaflet-demo-browser.test.cjs']],
  release: [...(process.env.GITHUB_ACTIONS === "true" ? [['node', 'ops/release/check-baseline.mjs']] : []), ['node','--test','tests/release/gv-prod-018/selection.test.cjs','tests/release/gv-prod-018/live-reuse.test.cjs','tests/release/gv-prod-018/check-log.test.cjs','tests/release/gv-prod-018/hotel-recovery.test.cjs','tests/release/gv-prod-018/frontend019.test.cjs'], ['node', '--test', 'tests/release/docker-lambda-targets.test.mjs'], ['node', '--test', 'tests/release/production-only-frontend.test.mjs'], ['node', '--test', 'tests/release/production-config.test.mjs'], ['node', '--test', 'tests/release/account-build-config.test.cjs'], ['node', '--test', 'tests/release/package-backend.test.cjs'], ['node', '--test', 'tests/release/live-ancestry.test.mjs'], ['node', '--test', 'tests/release/auth-custom-domain.test.mjs']],
  repo: [
    ['node', '.github/scripts/validate-repo.mjs'],
    ['node', 'scripts/validate-organization.mjs']
  ],

  'handoff-candidate': [['node', '--test', 'tests/frontend/booking-handoff-browser.test.cjs']],
  browser: [['node', '--test', 'tests/frontend/white-label-browser.test.cjs'], ['node', '--test', 'tests/frontend/consent-browser.test.cjs'], ['node', '--test', 'tests/frontend/classic-save-browser.test.cjs'], ['node', '--test', 'tests/frontend/account-lifecycle-browser.test.cjs'], ['node', '--test', 'tests/frontend/booking-cost-browser.test.cjs'], ['node', '--test', 'tests/frontend/journey-price-consistency-browser.test.cjs'], ['node', '--test', 'tests/frontend/shuffle-recovery-browser.test.cjs'], ['node', '--test', 'tests/frontend/one-search-browser.test.cjs']],

  backend: [
    ['node', '--test', 'tests/backend/trip-bank.test.cjs'],
    ['node', '--test', 'tests/backend/trip-bank-production.test.cjs'],
    ['node', '--test', 'tests/backend/trip-bank-search.test.cjs'],
    ['node', '--test', 'tests/backend/trip-bank-costs.test.cjs'],
    ['node', '--test', 'tests/backend/trip-bank-airports.test.cjs'],
    ['node', '--test', 'tests/opportunities/opportunity-engine.test.cjs'],
    ['node', '--test', 'tests/opportunities/opportunity-integration.test.cjs'],
    ['node', '--test', 'tests/opportunities/opportunity-builder.test.cjs'],
    ['node', '--test', 'tests/opportunities/pilot-arm.test.cjs'],
    ['node', '--test', 'tests/backend/search-activity.test.cjs'],
    ['python', '-B', 'tests/backend/search_activity_reporting_test.py'],
    ['python', '-B', 'tests/backend/searches_export_test.py'],
    ['node', '--test', 'tests/backend/trip-accuracy-005.test.cjs'],
    ['node', '--test', 'tests/backend/providers-ignav-agoda-id.test.cjs'],
    ['node', '--test', 'tests/backend/ignav-live-fares.test.cjs'],
    ['node', '--test', 'tests/backend/flight-quality-rule.test.cjs'],
    ['node', '--test', 'tests/backend/flight-quality-v48.test.cjs'],
    ['node', '--test', 'tests/backend/layover-rule-replay.test.cjs'],
    ['node', '--test', 'tests/backend/evidence-export-protections.test.cjs'],
    ['node', '--test', 'tests/backend/calendar-gap-plan.test.cjs'],
    ['node', '--test', 'tests/backend/airport-corrections.test.cjs'],
    ['node', '--test', 'tests/backend/layover-rule-scenarios.test.cjs'],
    ['node', '--test', 'tests/backend/week1-activation-plan.test.cjs'],
    ['node', '--test', 'tests/backend/nuitee-live-stays.test.cjs'],
    ['node', '--test', 'tests/backend/nuitee-rate-deadline.test.cjs'],
    ['node', '--test', 'tests/backend/nuitee-rate-deadline-experiment.test.cjs'],
    ['node', '--test', 'tests/backend/accommodation-coverage-audit.test.cjs'],
    ['node', '--test', 'tests/backend/schedule-collector.test.cjs'],
    ['node', '--test', 'tests/backend/global-expansion-offline.test.cjs'],
    ['node', '--test', 'tests/backend/global-expansion-02.test.cjs'],
    ['node', '--test', 'tests/backend/global-expansion-execution.test.cjs'],
    ['node', '--test', 'tests/backend/v55-vs-v2-acceptance.test.cjs'],
    ['node', '--test', 'tests/backend/promoted-destinations-v2.test.cjs'],
    ['node', '--test', 'tests/backend/schedule-intelligence.test.cjs'],
    ['node', '--test', 'tests/backend/v54-hybrid-quality-and-schedules.test.cjs'],
    ['node', '--test', 'tests/backend/schedule-collector-safety.test.cjs'],
    ['node', '--test', 'tests/backend/schedule-seasonality.test.cjs'],
    ['node', '--test', 'tests/backend/runtime-tzdata.test.cjs'],
    ['node', '--test', 'tests/backend/jinko-compare.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map-best-use.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map-trip-shapes.test.cjs'],
    ['node', '--test', 'tests/backend/hotel-price-memory.test.cjs'],
    ['node', '--test', 'tests/backend/recommendation-pool.test.cjs'],
    ['node', '--test', 'tests/backend/verification-stage1.test.cjs'],
    ['node', '--test', 'tests/backend/hotel-upgrade-policy.test.cjs'],
    ['node', '--test', 'tests/backend/hotel-memory-bayes.test.cjs'],
    ['node', '--test', 'tests/backend/read-plan.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map-route-variants.test.cjs'],
    ['node', '--test', 'tests/backend/data-expansion.test.cjs'],
    ['node', '--test', 'tests/backend/hotel-price-index.test.cjs'],
    ['node', '--test', 'tests/backend/hotel-planning.test.cjs'],
    ['node', '--test', 'tests/backend/analytics-9a.test.cjs'],
    ['node', '--test', 'tests/backend/analytics-v1.test.cjs'],
    ['node', '--test', 'tests/backend/analytics-email.test.cjs'],
    ['node', '--test', 'tests/backend/analytics-login-identify.test.cjs'],
    ['node', '--test', 'tests/backend/ga4-report.test.mjs'],
    ['node', '--test', 'tests/frontend/ga4-tag.test.cjs'],
    ['node', '--test', 'tests/backend/settings-file.test.cjs'],
    ['node', '--test', 'tests/backend/recs-v2-step1.test.cjs'],
    ['node', '--test', 'tests/backend/recs-v2-hotel-class.test.cjs'],
    ['node', '--test', 'tests/backend/recs-v2-overnight.test.cjs'],
    ['node', '--test', 'tests/backend/flight-price-memory.test.cjs'],
    ['node', '--test', 'tests/backend/ignav-fare-cache.test.cjs'],
    ['node', '--test', 'tests/backend/ignav-cost-controls.test.cjs'],
    ['node', '--test', 'tests/backend/ignav-quota-concurrency.test.cjs'],
    ['node', '--test', 'tests/backend/provider-spend-guard.test.cjs'],
    ['node', '--test', 'tests/backend/price-basis.test.cjs'],
    ['node', '--test', 'tests/backend/serpapi-discovery.test.cjs'],
    ['node', '--test', 'tests/backend/production-settings-tooling.test.cjs'],
    ['node', '--test', 'tests/backend/ignav-calendar.test.cjs'],
    ['node', '--test', 'tests/backend/ignav-calendar-time-budget.test.cjs'],
    ['node', '--test', 'tests/backend/ignav-calendar-paid-safety.test.cjs'],
    ['node', '--test', 'tests/backend/ignav-calendar-claims.test.cjs'],
    ['node', '--test', 'tests/backend/nuitee-stay-grace.test.cjs'],
    ['node', '--test', 'tests/backend/explore-hotel-recovery.test.cjs'],
    ['node', '--test', 'tests/backend/explore-hotel-recovery-search.test.cjs'],
    ['node', '--test', 'tests/backend/factual-corrections-v54.test.cjs'],
    ['node', '--test', 'tests/backend/nuitee-v1-cohort.test.cjs'],
    ['node', '--test', 'tests/backend/dataset-corrections-validator.test.cjs'],
    ['node', '--test', 'tests/backend/price-calibration.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-integration.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-oracle.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-team-access.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-hands-on-fixes.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-hands-on-fixes-2.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-hands-on-fixes-3.test.cjs'],
    ['node', '--test', 'tests/backend/flight-intelligence.test.cjs'],
    ['node', '--test', 'tests/backend/owner-schedule.test.cjs'],
    ['node', '--test', 'tests/backend/flight-intelligence-quality.test.cjs'],
    ['node', '--test', 'tests/backend/flight-intelligence-v50.test.cjs'],
    ['node', '--test', 'tests/backend/flight-intelligence-v51.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-fix4-feasibility.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-date-pass.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-archive-rollout.test.cjs'],
    ['node', '--test', 'tests/backend/v54-early-travel-burden.test.cjs'],
    ['node', '--test', 'tests/backend/v54-exact-failure-scope.test.cjs'],
    ['node', '--test', 'tests/backend/v54-verified-alternatives.test.cjs'],
    ['node', '--test', 'tests/backend/v54-early-burden-parity.test.cjs'],
    ['node', '--test', 'tests/backend/v54-shuffle-parity.test.cjs'],
    ['node', '--test', 'tests/backend/v55-quality-and-blockers.test.cjs'],
    ['node', '--test', 'tests/backend/v55-1-quality-fixes.test.cjs'],
    ['node', '--test', 'tests/backend/v56-experience-portfolio-interfaces.test.cjs'],
    ['node', '--test', 'tests/backend/gv-di-500-c2-offline-integration.test.cjs'],
    ['node', '--test', 'tests/backend/public-v2-serving.test.cjs'],
    ['node', '--test', 'tests/backend/v54-hotel-calibration.test.cjs'],
    ['node', '--test', 'tests/backend/planner-v2-validation-report.test.cjs'],
    ['node', '--test', 'tests/backend/booking-evidence.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map-full-pass.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map-city-expansion.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map-optimizer.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map-store-shared-client.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map-agoda-keys.test.cjs'],
    ['node', '--test', 'tests/backend/fare-map-metro-identity.test.cjs'],
    ['node', '--test', 'tests/backend/destination-admission-v51.test.cjs'],
    ['node', '--test', 'tests/backend/six-month-optimizer.test.cjs'],
    ['node', '--test', 'tests/backend/generated-tour-planning-dates.test.cjs'],
    ['node', '--test', 'tests/backend/server-http.test.cjs'],
    ['node', 'backend/validation/validate-gv-rec-687b-p3.js'],
    ['node', 'backend/validation/validate-gv-rec-687b.js'],
    ['node', 'backend/validation/validate-gv-data-701a.js'],
    ['node', 'backend/validation/validate-gv-data-701b.js'],
    ['node', 'backend/validation/validate-gv-rec-702a.js'],
    ['node', 'backend/validation/validate-gv-rec-702b.js'],
    ['node', 'backend/validation/validate-gv-rec-702b-r1.js'],
    ['node', 'backend/validation/validate-gv-rec-702c.js'],
    ['node', 'backend/validation/validate-gv-rec-702c-r2.js'],
    ['node', 'backend/validation/validate-gv-rec-702d.js'],
    ['node', 'backend/validation/validate-gv-rec-702d-r1.js'],
    ['node', 'backend/validation/validate-gv-rec-702e.js'],
    ['node', 'backend/validation/validate-gv-web-fe-r2.js']
  ],

  frontend: [
    ['node', '--test', 'tests/frontend/white-label.test.cjs', 'tests/frontend/home-currencies.test.cjs'],
    ['node', 'tests/frontend/validate-fixture-paths.mjs'],
    ['node', '--test', 'tests/frontend/page-layout.test.mjs'],
    ['node', '--test', 'tests/frontend/seo-dec.test.mjs'],
    ['node', '--test', 'tests/frontend/booking-ignav-links.test.cjs'],
    ['node', '--test', 'tests/frontend/booking-trip-v2.test.cjs'],
    ['node', 'frontend/validation/validate-gv-data-701c.js'],
    ['node', '--test', 'tests/frontend/trip-search.test.cjs'],
    ['node', '--test', 'tests/frontend/v54-alternative-headers.test.cjs'],
    ['node', '--test', 'tests/frontend/v54-frontend-reliability.test.cjs'],
    ['node', 'frontend/validation/validate-gv-web-fe-r3-1b.js']
  ],

  web: [
    ['node', 'web/validation/validate-gv-web-707a.mjs'],
    ['node', 'web/validation/validate-gv-web-708a.mjs'],
    ['node', 'web/validation/validate-gv-web-fe-r3.mjs'],
    ['node', 'web/validation/validate-gv-web-fe-r3-2.mjs'],
    ['node', '--test', 'web/validation/validate-gv-live-712c.test.mjs']
  ],

  account: [
    ['node', '--test', 'tests/backend/login-history.test.cjs'],
    ['python', '-B', 'tests/backend/login-history-report.test.py'],
    ['node', 'backend/validation/validate-gv-production-account.js'],
    ['node', 'backend/validation/validate-gv-account-705b-r3.js'],
    ['node', 'backend/validation/validate-gv-account-705c.js'],
    ['node', 'backend/validation/validate-gv-account-705c-r4.js'],
    ['node', 'backend/validation/validate-gv-book-706a.js']
  ],

  providers: [
    ['node', 'backend/validation/validate-gv-live-712.js'],
    ['node', 'backend/validation/validate-gv-flight-703c.js'],
    ['node', 'backend/validation/validate-gv-flight-703e.js'],
    ['node', 'backend/validation/validate-gv-web-707b.js'],
    ['node', 'backend/validation/validate-gv-web-707b-r1.js'],
    ['node', 'backend/validation/validate-gv-hotel-708c.js']
  ],

  performance: [
    ['node', '--test', 'tests/performance/validate-gv-perf-r2.test.js'],
    ['node', '--test', 'tests/performance/validate-gv-perf-r3.test.js'],
    ['node', '--test', 'tests/performance/validate-gv-perf-r4.test.js'],
    ['node', '--test', 'tests/performance/validate-gv-perf-r5.test.js'],
    ['node', '--test', 'tests/performance/recommendation-benchmark.test.cjs'],
    ['node', '--test', 'tests/performance/hybrid-benchmark.test.cjs']
  ],

  syntax: [
    ['node', '--check', 'tests/performance/cached-opportunity-overlap.cjs'],
    ['node', '--check', 'backend/lambda.js'],
    ['node', '--check', 'backend/staging-lambda.js'],
    ['node', '--check', 'backend/staging-lambda-702d.js'],
    ['node', '--check', 'backend/services/domain/tours/generated-tour.js'],
    ['node', '--check', 'backend/services/domain/live-fares/affordable-flight-discovery-684b.js'],
    ['node', '--check', 'backend/services/domain/routing/route-diversity-687b.js'],
    ['node', '--check', 'backend/services/cities/registry/worldwide-city-registry-701a.js'],
    ['node', '--check', 'backend/services/admin/audits/global-recommendation-coverage-702a.js'],
    ['node', '--check', 'backend/services/admin/audits/global-recovery-priority-702b.js'],
    ['node', '--check', 'backend/services/admin/audits/global-provider-recovery-smoke-plan-702c.js'],
    ['node', '--check', 'backend/services/cities/recovery/reviewed-recovery-overlay-702c-r2.js'],
    ['node', '--check', 'backend/services/cities/recovery/staging/staging-reviewed-recovery-702d.js'],
    ['node', '--check', 'backend/services/cities/recovery/reviewed-activation-promotion-702e.js'],
    ['node', '--check', 'frontend/runtime/api-client.js'],
    ['node', '--check', 'frontend/scripts/trip-search.js'],
    ['node', '--check', 'frontend/scripts/results.js'],
    ['node', '--check', 'frontend/scripts/home.js']
  ]
};
groups.browser.push(['node', '--test', 'tests/frontend/trip-continuity-browser.test.cjs']);

const defaultGroups = ['repo', 'backend', 'frontend', 'performance', 'syntax'];

const selected = process.argv.slice(2);
const requested = selected.length === 0 || selected.includes('default')
  ? defaultGroups
  : selected;

const unknown = requested.filter((name) => !groups[name]);
if (unknown.length) {
  console.error(`Unknown test group(s): ${unknown.join(', ')}`);
  console.error(`Available groups: default, ${Object.keys(groups).join(', ')}`);
  process.exit(2);
}

function commandLabel(command) {
  return command.map((part) => JSON.stringify(part)).join(' ');
}

let ran = 0;

for (const groupName of requested) {
  console.log(`\n=== GlobeVoy test group: ${groupName} ===`);
  for (const command of groups[groupName]) {
    const file = command.at(-1);
    if (typeof file === 'string' && /\.(?:js|mjs|cjs)$/.test(file) && !fs.existsSync(file)) {
      console.error(`FAIL missing test target: ${file}`);
      process.exit(1);
    }

    const [bin, ...args] = command;
    const executable = bin === 'node' ? process.execPath : bin;
    console.log(`> ${commandLabel([bin, ...args])}`);

    const result = spawnSync(executable, args, {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: process.env
    });

    if (result.error) {
      console.error(`FAIL could not start command: ${result.error.message}`);
      process.exit(1);
    }

    if (result.status !== 0) {
      console.error(`FAIL group ${groupName}: ${file || commandLabel(command)} exited with code ${result.status}`);
      process.exit(result.status || 1);
    }

    ran += 1;
  }
}

console.log(`\nPASS GlobeVoy test runner: ${ran} command(s) across ${requested.length} group(s).`);
