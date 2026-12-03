# GlobeVoy engineering handover (3 December 2026)

This is for the next engineer or agent (Codex or Claude) picking this up. It covers the state after checkpoint 1, the V40 quota hotfix and the Task 2–6 sprint. Read `AGENTS.md`, `docs/START_HERE.md` and `docs/recs-v2/GV_REC_CHECKPOINT_1.md` (on `gv-rec-week1`) first.

## Production (unchanged by this sprint)
- **Lambda:** `globevoy-recommendations` (us-east-2) serves `$LATEST` = **V40**, which is `main` e3643d8 (PR #227, the Ignav quota concurrency hotfix).
  - CodeSha256 `/quFrx1qFWsXU5t+hT8ptHYM47YGj+q46a6WqIOxK+Q=`.
  - Settings: 57 keys, hash `46ff1e59dae50f92`.
- **Ignav quota:** `IGNAV_QUOTA_ENABLED=off`. The other `IGNAV_QUOTA_*` keys are in place, and the stop row `IGNAVSTOP#globevoy-ignav-production` is enabled with fingerprint `b6a56fc7…`.
  - Reactivation steps are in `docs/releases/GV-IGNAV-QUOTA-CONCURRENCY.md`. Reactivation needs owner approval.
- **Rollback:** V39 zip in `globevoy-week1/.cache/rollback-pre-checkpoint1/`, V40 zip in `globevoy-v40/.cache/`.
- **Owner's Ignav dashboard limit:** USD 10. Do not change it.

## Waiting for the owner (nothing here may be done without approval)
1. **Merge PR #226** (`gv-rec-week1`, 667fa5d; reconciled with the hotfix and keeps the purpose caps). Deploy it as **V41**, with V40 as rollback, then activate Week 1 using `ops/release/activate-week1.cjs`:
   - **Steps:** dedupe-stable, then member-fill, then layover-rule.
   - **Keep off:** short trips.
   - **Package:** `globevoy-week1/.cache/week1-preview-667fa5d.zip`.
2. **Re-enable the Ignav quota** on V40 or V41 (the steps are in the hotfix doc).
3. **SerpApi:** written permission for planning, storage and display; then settings, key and a shadow run (`docs/releases/GV-SERPAPI-DISCOVERY.md`).
4. **Ignav calendar:**
   - Confirm the flexible-search response fields from Ignav's documentation (a free read).
   - Then add a store, a schedule and a purpose cap (`docs/releases/GV-IGNAV-CALENDAR.md`).

## Branches (stacked; each is one task; none merged; all pushed)
| Branch | Head | Builds on | Task | Doc |
|---|---|---|---|---|
| `gv-rec-week1` (PR #226) | 667fa5d | main e3643d8 | Week 1 + hotfix reconciliation | `docs/recs-v2/GV_REC_CHECKPOINT_1.md` |
| `feat/provider-spend-guard` | 72ff948 | 667fa5d | Shared Ignav and SerpApi spending guard | `docs/releases/GV-PROVIDER-SPEND-GUARD.md` |
| `feat/price-basis` | 139be50 | 72ff948 | Price-basis normalisation | `docs/releases/GV-PRICE-BASIS.md` |
| `feat/serpapi-discovery` | dc2a3b6 | 139be50 | Explore and Deals discovery, `providerPlan`, optimizer `discoveryRows` | `docs/releases/GV-SERPAPI-DISCOVERY.md` |
| `feat/ignav-calendar` | b5a2160 | dc2a3b6 | Calendar matrix, priorities, collector | `docs/releases/GV-IGNAV-CALENDAR.md` |
| `feat/hybrid-benchmark` | see `git log` | ec17a44 | Six-engine offline benchmark and this handover | `docs/recs-v2/GV_HYBRID_BENCHMARK.md` |

- **Merging:** merge in this order, opening one PR per branch against the previous one, or against `main` after each merge.
- **Production effect when merged:** none, because every new path is behind a flag that is off by default:
  - `fare-map-optimizer.js` only reads `options.discoveryRows` when a caller passes it.
  - `generated-tour.js` passes it only when `SERPAPI_DISCOVERY` or `IGNAV_CALENDAR_READ` is on.

## Key design decisions
- **Spending guard:**
  - One engine (`providers/shared/provider-quota.js`) with a spec per provider.
  - The Ignav spec keeps its settings, rows, reasons and production fingerprint (pinned in a test).
  - **New controls:** an hourly cap (part of the fingerprint only when set), a `<P>KILL=on` kill switch that needs no store, per-search caps (`createSearchSpend`) and attribution (`createSpendLedger`).
- **Price basis:** `domain/pricing/price-basis.js` makes the basis explicit.
  - A party total is never multiplied, and results are stamped so normalising twice is idempotent.
  - A total for another party is rejected, not rescaled.
  - Unknown semantics give a conservative range and are never verified.
  - Production pricing (`traveller-pricing.js`) is unchanged, and its party rules are reused.
- **Discovery, never verification:**
  - Explore, Deals and calendar rows enter the optimizer as `estimateOnly` fares with their own `source`.
  - Their legs are `ESTIMATED` and still go through the same live Ignav and Nuitée checks.
  - Ranking stays the optimizer's total vacation value, and Deals' discount is metadata only.
- **Canonical one-adult USD SerpApi requests:** a one-adult price is a per-passenger estimate (Explore prices are measured party totals). This maximises SerpApi's shared one-hour cache.
- **Round-trip split:** each round-trip price becomes two one-way rows at half the price each. This is an estimate, and Ignav prices each leg.
- **Calendar:**
  - One matrix for outbound, return and intercity pairs, so the V2 joint planner can use `lookup` and `datesFor`.
  - The Ignav source refuses every request until its fields are confirmed.

## Tests added (all registered in `scripts/run-tests.mjs`)
| File | Group | Tests |
|---|---|---|
| `tests/backend/provider-spend-guard.test.cjs` | backend | 12 |
| `tests/backend/price-basis.test.cjs` | backend | 10 |
| `tests/backend/serpapi-discovery.test.cjs` | backend | 11 |
| `tests/backend/ignav-calendar.test.cjs` | backend | 9 |
| `tests/performance/hybrid-benchmark.test.cjs` | performance | 2 |

- The existing Ignav quota tests (19) pass unchanged.
- `npm test` passed on `dc2a3b6` (97 commands, 0 failures).
- The backend group (66 commands), the performance group and `test:repo` pass on the final branch.
- **Self-review fix (b5a2160):** calendar rows were subject to the 3-day cached-fare age limit. They are now accepted up to 28 days old, following the calendar's own freshness policy.

## Offline benchmark (simulation only, see `GV_HYBRID_BENCHMARK.md`)
- **Calendar:** availability 0.83 → 0.86; at C$800, 0.13 → 0.25; for families, 0.67 → 0.75; about +US$0.002 a search.
- **Explore and Deals:** more destinations, no simulated availability gain. Up to +US$0.03 a search with no SerpApi cache.
- **Explore latency:** adds about 4.5 s. Fix this before any shadow run.
- **Hybrid:** estimated US$0.062 a search against US$0.022 today.

## How to continue
- Work from `feat/hybrid-benchmark`, which contains everything. Run `node scripts/run-tests.mjs backend` and `npm run test:repo`.
- **Benchmark:**
  - Quick run: `node tests/performance/hybrid-benchmark.cjs --quick`, about 1 minute.
  - Full run: `node tests/performance/hybrid-benchmark.cjs --save name`, about 3 minutes, written to `.cache/`, which is never committed.
- **Never:**
  - commit `.cache/`, credentials or raw supplier responses;
  - run live supplier calls, merges, deploys or setting changes without the owner's approval;
  - publish Nuitée-relative percentages.
- **Next engineering priorities (offline):**
  - fix the Explore latency risk (do not wait for discovery on the first reads);
  - the V2 joint planner prototype (GV-REC-V2-012) on the calendar matrix;
  - calibration of discovery priors against live prices (V2-011);
  - the hotel prior (V2-020);
  - Bradley–Terry preference learning, kept as an objective.
