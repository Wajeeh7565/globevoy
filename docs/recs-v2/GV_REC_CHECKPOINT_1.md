# GV-REC-CHECKPOINT-1: first implementation checkpoint (for review)

Prepared 3 December 2026. **Status 3 December, 10:45 UTC** (the section 1 baseline below is the morning's, before the hotfix).
- **Step C done: week 1 deployed as Lambda version 41 at 10:33 UTC** (PR #226, merge `5923702`), every week 1 setting off, settings unchanged (section 5, "Deployment record"). The 24 h acceptance window runs until 10:35 UTC on 4 December.
- **Cap reactivated on V40 at 10:30 UTC** (owner approval, 3 December): ledger reconciled with logged use first; three controlled searches passed (section 4, "Reactivation").
- **Cap:** the Ignav spending cap was switched on at about 08:10 UTC. It blocked concurrent reservations, and two searches came back empty. It was switched **off** at 08:48 UTC (section 4).
- **Hotfix:** PR #227 (GV-IGNAV-QUOTA-CONCURRENCY) was merged as `e3643d8` and deployed as Lambda **version 40**, with the quota still off.
- **This branch:** it now includes that hotfix and keeps its purpose caps.

Nothing else has been deployed, configured or bought. Each other production step needs its own owner approval. The owner has decided there is no separate staging deployment: after review, the branch goes to a controlled production deployment with every new setting off.

This is sprint 1 of `docs/GV-PROVIDER-IMPLEMENTATION-PLAN.md` (branch `gv-provider-serpapi`), workstreams W1, W2 and W5. It begins the 2 December Final Recommendation System Proposal (`GV_REC_V2_STRATEGY.md`): V2 planner, joint itinerary optimisation, Ignav calendars, price calibration and Bradley–Terry ranking. That proposal is unchanged.

## 1. Production baseline (verified read-only, 3 December 2026)

Read with the AWS CLI (account `216241083409`, `us-east-2`). Only setting **names** and hashes were printed, never values.

| Part | What runs | Evidence |
|---|---|---|
| Backend | Lambda `globevoy-recommendations` **version 39**, `9555f36` ("GV-ANALYTICS login identify (main-9555f36)") | `$LATEST` and V39 have the same CodeSha256 `SeZmddvFok5r4szwnymLrYM1yHHQKr3v2BAE4PM+b7I=`, last modified 2026-12-02 23:38:41 UTC, revision `1843dc93-8d04-48b1-9591-b61d00dba5a8`. nodejs24.x, 90 s timeout, 1,769 MB |
| How traffic arrives | The Function URL is on the **unqualified** function, so `$LATEST` serves every search. There are no aliases | `get-function-url-config`, `list-aliases` |
| Settings | 46 keys. Hash of the sorted names and values `036da4d74d3b9d06`, identical on `$LATEST`, V39 and V38 | Local hash; values not printed |
| Website | `9555f365a6112bcf6e10384e61b6935fb15e7931`, Amplify `dttux5e6ddtzb/main` job 282 (succeeded 2 December 18:41 EST) | `globevoy.com/release-manifest.json`: that commit, `onMain`, built 2026-12-02 23:40:21 UTC |
| Git | `origin/main` = `9555f36` | `git log` |

Earlier versions: V35 `0274a5e`; V36 and V37 the containment; V38 `f98151e` (containment reversed).

**Week 1 settings are absent in production**, so every one is off: `FARE_MAP_DEDUPE_ROUTES`, `FARE_MAP_STABLE_RESULTS`, `FARE_MAP_LAYOVER_RULE`, `FARE_MAP_MAX_CONNECTION_MIN`, `FARE_MAP_MAX_STOPS`, `FARE_MAP_DIRECT_PREMIUM_PCT`, `FARE_MAP_SHORT_TRIPS`, `FARE_MAP_SHORT_TRIPS_BELOW_USD`, `FARE_MAP_MEMBER_FILL`, `IGNAV_QUOTA_PURPOSE_CAPS`. None is in `backend/config/lambda-settings.json` either. This pull request adds no setting and changes no production configuration.

Other production facts that matter here:
- `PRICE_INDEX_STORAGE` and `PRICE_INDEX_PLANNING` are **on**, as are `FARE_MAP_OPPORTUNITY_CATALOGUE` (with bucket and prefix) and `FARE_MAP_BEST_USE_TOPUP`. This conflicts with Nuitée's written answer that Price Index data may not be stored or used in our estimates. Turning them off is step A, separate from this pull request.
- No `IGNAV_QUOTA_*` setting and no Ignav ledger table exist, so **Ignav spending is not capped** (step B).

## 2. `gv-rec-week1` against the baseline

- `origin/main` (9555f36) is merged in as `0a7cef3`. The only file both sides changed, `scripts/run-tests.mjs`, merged automatically.
- Against production only backend domain code, tests, docs and the test runner differ. **No website file changes.** Backend files:
  - `domain/fare-map/fare-map-optimizer.js`;
  - `domain/live-fares/flight-quality-rule.js` (new);
  - `domain/live-fares/ignav-live-fares.js`;
  - `domain/live-fares/verification-session.js`;
  - `domain/tours/generated-tour.js`;
  - `providers/flights/ignav/ignav-quota.js` (adds optional purpose caps; the stop-row fingerprint is unchanged).

| Check | Result |
|---|---|
| `npm test` (default groups) on tree `8aff1e8` | **PASS**: 91 commands across 5 groups, 0 failures |
| Offline harness, settings off, against production `main`: Toronto, C$1,500–5,000, seed 7 | **Identical** apart from timing: same trips, budget use, nights, cities, Ignav sends |
| Worldwide matrix (section 3) | 32 of 32 runs completed; 0 budget violations in any variant |

Not tested: a live production search, a deployed Lambda, AWS-side quota enforcement.

## 3. Worldwide before-and-after results (offline)

**Method.** `tests/performance/recommendation-investigation.cjs --json` with `BENCH_LIVE_PROFILE=prod` and production's settings, mocked providers, the local fare snapshot (no live requests). Ten departure cities: Toronto, Vancouver, New York, Los Angeles, Mexico City, London, Paris, Dubai, Singapore, Sydney. Budgets C$1,000, 1,500, 2,000, 3,000, 5,000 and 10,000. Seeds 1 and 2, one and two adults. That is **240 searches per variant**, each scored signed in and signed out.

Variants: `base` = production; `noise` = a second identical production run (run-to-run variation); each week 1 setting alone; `all` = all together (`DEDUPE_ROUTES`, `STABLE_RESULTS`, `LAYOVER_RULE`, `SHORT_TRIPS`, `MEMBER_FILL=initial`). Aggregated with `node tests/performance/week1-matrix-aggregate.cjs <dir>`. Latency is the harness figure scaled to production seconds.

**Signed-in members**

| Variant | Distinct trips / page | Empty pages | Multi-city pages | Provider requests / search (max) | p95 latency | Budget violations | Pages with a duplicate route | Countries / page |
|---|---|---|---|---|---|---|---|---|
| base (production) | 2.28 | 8.8% | 55.8% | 12.28 (20) | 15.7 s | 0 | **9** | 3.07 |
| noise (base again) | 2.29 | 8.8% | 55.4% | 12.28 (20) | 15.6 s | 0 | 9 | 3.04 |
| dedupe | 2.29 | 8.8% | 55.8% | 12.28 (20) | 15.6 s | 0 | **0** | 3.11 |
| stable | 2.28 | 8.8% | 55.4% | 12.24 (20) | 15.6 s | 0 | 9 | 3.02 |
| layover | 2.29 | 8.8% | 55.8% | 12.24 (20) | 15.6 s | 0 | 9 | 3.05 |
| short | 2.30 | 8.8% | 55.8% | 12.29 (20) | 15.6 s | 0 | 10 | 3.04 |
| memberfill | 2.28 | 8.8% | 55.8% | 12.35 (20) | 15.6 s | 0 | **0** | 3.09 |
| **all** | 2.29 | 8.8% | 55.4% | 12.35 (20) | 15.5 s | 0 | **0** | 3.03 |

**Guests:** every variant shows 0.91 trips a page, 8.8% empty, 10.3 requests a search (max 17), p95 15.6 s, 0 violations and 0 duplicate pages. Multi-city pages range 46.7–49.2% (base 47.5%).

**Pages that differ from base, same search (of 240)**

| Variant | Member pages changed (more / fewer trips) | Guest pages changed |
|---|---|---|
| noise | 23 (4 / 2) | 15 |
| dedupe | 32 (8 / 7) | 18 |
| stable | 24 (4 / 6) | 19 |
| layover | 18 (3 / 2) | 16 |
| short | 33 (6 / 4) | 17 |
| memberfill | 27 (5 / 6) | 12 |
| all | 48 (11 / 11) | 24 |

**By departure city, members, base → all (distinct trips; empty pages unchanged):** Toronto 2.13 → 2.08 (8.3%); Vancouver 2.08 → 2.04 (12.5%); New York 1.92 → 1.96 (16.7%); Los Angeles 1.79 → 1.75 (12.5%); Mexico City 2.42 → 2.50 (0%); London 2.71 → 2.75 (0%); Paris 2.75 → 2.75 (0%); Dubai 2.13 → 2.17 (20.8%); Singapore 2.67 → 2.71 (0%); Sydney 2.25 → 2.17 (16.7%).

**By budget, members, base → all:** C$1,000 1.35 → 1.35; 1,500 2.15 → 2.13; 2,000 2.75 → 2.70; 3,000 2.65 → 2.68; 5,000 2.50 → 2.55; 10,000 2.30 → 2.33.

**What this shows**
- **Safe to deploy off and to switch on:** no setting, alone or together, adds a budget violation, raises requests per search above production's maximum (20 members, 17 guests), raises latency or adds empty pages, in any of the ten cities.
- **Route deduplication works worldwide:** member pages with a duplicate route fall from 9 to 0, alone and together, without fewer trips on average.
- **Member fill (`initial`) also clears the duplicates** and leaves trip counts unchanged.
- **Most single-setting changes are the size of run-to-run noise.** A second production run changes 23 member pages. Only dedupe (32), short (33) and all (48) clearly exceed it, and their gains and losses roughly balance.

**Limits, stated plainly**
- **The layover rule cannot trigger offline.** The harness returns direct flights only, so its 18 changed pages are noise. It must be measured in production through `stopoverOpportunities` (checkpoint 2).
- **`stable` cannot show its effect here.** The harness already fixes the seed; its purpose (the same search on the same day gives the same trips) is a production measurement in step D. Its 24 changed pages match the noise run.
- **Short trips do not open low budgets yet.** C$1,000 pages are unchanged (1.35 trips); this needs the price work (V2-010/011). It stays off.
- No setting changes the 8.8% of searches that come back empty. 18 of the 21 are at C$1,000 (every city with empty pages); the other 3 are Dubai and Vancouver at C$1,500. That is catalogue and price coverage, not week 1.
- Mocked providers and a snapshot, not live prices.

## 4. Ignav spending cap (step B: applied, rolled back, hotfixed; currently off)

**Incident and hotfix.** Full record: `docs/releases/GV-IGNAV-QUOTA-CONCURRENCY.md` on `main`.
- **What happened:** with the cap on, a search's roughly six simultaneous reservations conflicted on the shared counter rows (DynamoDB `TransactionConflict`). The quota then failed closed with `ignav-quota-unavailable`, so trips lacked live flight legs and two signed-in Toronto searches at 08:33–08:34 UTC came back empty.
- **Fix:** reservations now run one at a time per instance, pure conflicts are retried, and both respect the search deadline.
- **Validation:**
  - On a temporary DynamoDB table, the old code allowed 1 of 72 simultaneous reservations and the fixed code allowed all 72, with exact counters.
  - On the production table under the test account `globevoy-ignav-check` (rows deleted afterwards), the deployed V40 code allowed 12 of 12 and then 24 of 24, with counters exact at 36. The production account's counters stayed at 10.

**Production now:**
- **Code:** V40 `/quFrx…` (main-e3643d8).
- **Quota:** `IGNAV_QUOTA_ENABLED=off`. The other 10 quota settings, the ledger table, the policy and the stop row stay in place. Settings hash `46ff1e59dae50f92`.

**Reactivation (needs owner approval):**
1. Set `IGNAV_QUOTA_ENABLED=on` with a revision-guarded update.
2. Watch the first 3 searches: no `ignav-quota-unavailable`; Ignav requests per search as before; both counters rise by the requests sent.

Rollback: set it to `off` again.

The record of the first activation follows.

**Current use** (CloudWatch Logs Insights, `gv-verification-invocation`, field `verification.usage.ignav.sends`):

| Day (UTC) | Searches | Ignav requests |
|---|---|---|
| 30 November | 54 | 250 |
| 1 December | 29 | 156 |
| 2 December | 19 | 122 |
| 3 December (part) | 9 | 58 |

At most 15 requests per search. Lambda invocations ranged from 9 to 3,101 a day (3,101 on 19 November), so a spike can be much larger than today's use.

**Proposed settings** (about US$20 a month at US$0.002 a request):

| Setting | Value |
|---|---|
| `IGNAV_QUOTA_ENABLED` | `on` |
| `IGNAV_QUOTA_APPROVED` | `true` |
| `IGNAV_CONTROL_TABLE` | the stack output `ControlTableName` (CloudFormation names the table) |
| `IGNAV_QUOTA_ACCOUNT` | `globevoy-ignav-production` |
| `IGNAV_QUOTA_PERIOD` | `monthly` |
| `IGNAV_QUOTA_PERIOD_START` | `2026-12-01T00:00:00Z` |
| `IGNAV_QUOTA_BILLING` | `10000` |
| `IGNAV_QUOTA_DAILY` | `670` |
| `IGNAV_QUOTA_FARE_UNITS` / `IGNAV_QUOTA_LINK_UNITS` | `1` / `1` |
| `IGNAV_QUOTA_WARN_PERCENT` | `50,80,95` |
| `IGNAV_QUOTA_PURPOSE_CAPS` | unset (until the calendar collector exists) |

Configuration fingerprint for these values: `b6a56fc76dbf2614277340e652e1dddca04f47e1b53a852d5374bd36a3f8b3fd`. It is **identical under the V39 code and the week 1 code**, so the cap can go on before or after step C. Billing window 2026-12-01 to 2027-01-01.

**Runbook**
1. Deploy `ops/ignav/control-template.yml` as its own stack with `IgnavQuotaAccount=globevoy-ignav-production` and `FareMapTableArn=arn:aws:dynamodb:us-east-2:216241083409:table/globevoy-fare-map`. The template validates. It creates the table (retained on delete) and two managed policies.
2. Attach the `QuotaPolicyArn` output to the role `globevoy-recommendations-role-tdjd59uh`. The lease policy is optional and not needed now.
3. Seed the stop row: `pk = IGNAVSTOP#globevoy-ignav-production`, `sk = control`, `enabled` = true, `configuration` = the fingerprint above.
4. Add the settings above with a read, merge and revision-guarded update (names only in logs).
5. Verify: one search returns trips; the `IGNAV#globevoy-ignav-production` counters rise by the requests sent; setting the stop row's `enabled` to false stops Ignav calls while searches still return (then set it back).

**The quota fails closed.** A DynamoDB error, a missing permission or a fingerprint mismatch blocks Ignav requests, and searches then return fewer verified trips. Steps 1–3 must therefore be complete before step 4.

**Applied, 3 December 2026 (owner approval: 10,000 a month, 670 a day, after verifying the table, permissions and configuration).**

| Check before activation | Result |
|---|---|
| Stack `globevoy-ignav-control` | `CREATE_COMPLETE`. Table `globevoy-ignav-control-IgnavControlTable-DQQ451BZ2FPK`: active, on-demand, encrypted, point-in-time recovery on, TTL on `ttl`, retained on delete |
| Policy on `globevoy-recommendations-role-tdjd59uh` | `IgnavQuotaRuntimePolicy` attached (the lease policy is not) |
| IAM simulation for the role | **Allowed:** check the stop row; read counters; update counters inside a transaction. **Denied:** counter update outside a transaction, any write to the stop row, another account's keys, Scan |
| Quota code (this branch) against the real table, from an operator machine | Stop row off → `ignav-quota-stopped`; on → allowed, daily and billing counters 0 → 1 (one test unit, no Ignav call); different limits → `ignav-quota-stopped` (fingerprint); no approval → `ignav-quota-unconfigured`; wrong table → `ignav-quota-unavailable` |
| Fingerprint | `b6a56fc7…b3fd`, identical under V39 and this branch; stop row seeded `enabled` = true with it |
| Lambda update | Revision-guarded (from `1843dc93…`), code unchanged (`SeZmdd…`), 46 → 57 keys, settings hash `036da4d74d3b9d06` → `371847fdb5f3f5fa`, `LastUpdateStatus` Successful |

**First activation outcome:** the first real searches failed (see the incident above), and the cap was switched off. Before that, the plan was as follows. no search reached the Lambda in the hour after activation (night in North America). The first searches should raise both counters by their Ignav requests and log no `ignav-quota-unavailable`. If they log it, roll back at once (below).

**Rollback:** set `IGNAV_QUOTA_ENABLED=off` (or remove the `IGNAV_QUOTA_*` keys) with a revision-guarded update, then detach the policy. The table is retained.

**Reactivation, 3 December 2026 (owner approval; V40 with the concurrency hotfix)**

| Step | Result |
|---|---|
| Usage reconciliation (CloudWatch `ignav-usage`, 1 Dec 00:00 – 3 Dec 10:22 UTC) | 384 fare requests (158 / 122 / 104) and 3 booking-link requests from the Lambda. The ledger held only 10 (the test unit and the 9 incident sends) |
| Ledger correction (conditional on the counters still being 10) | Billing window 2026-12-01: 10 → **388**. Day 2026-12-03: 10 → **107**. Both are the logged requests plus the 1 operator test unit, so they are conservative. Calls from operator machines are not in these logs; the Ignav dashboard remains the reference |
| Pre-checks | `$LATEST` CodeSha256 = V40; settings hash `46ff1e59dae50f92`; the fingerprint computed from the live settings equals the stop row's (`b6a56fc7…`); the stop row is enabled |
| Switch | `IGNAV_QUOTA_ENABLED=on`, revision-guarded (`dcbe9957` → `6079929b`); code unchanged; 57 keys; hash **`371847fdb5f3f5fa`** |
| Controlled searches (Toronto: C$2,500 × 1, C$1,500 × 2, C$4,000 × 2) | Every search returned trips (1, 1 and 3). 20 fare requests were sent; both counters rose by **exactly 20** (billing 388 → 408, day 107 → 127); 0 `blocked`, 0 `ignav-quota-unavailable` |

**Billing-limit note.** The owner's Ignav dashboard limit (US$10, unchanged) is about 5,000 requests at US$0.002, below the ledger's 10,000 a month. The dashboard limit is therefore the binding outer limit. The ledger's daily 670 and the purpose caps still bound spikes. Lowering the ledger's billing limit below the dashboard limit would let GlobeVoy stop gracefully before Ignav refuses requests, but that is an owner decision and is not changed here.

## 5. Production deployment and rollback procedure (step C)

**Current production before step C** (3 December, after the cap reactivation): `$LATEST` = **V40**, main-e3643d8, CodeSha256 `/quFrx1qFWsXU5t+hT8ptHYM47YGj+q46a6WqIOxK+Q=`; **57 settings, hash `371847fdb5f3f5fa`** (`IGNAV_QUOTA_ENABLED=on`). Week 1 deploys as **V41**; its rollback is **V40** (not V39: V39 lacks the quota hotfix and must not run while the cap is on).

Before deploying:
1. Confirm `$LATEST` is still V40 (CodeSha256 above) and the settings hash is still `371847fdb5f3f5fa`. If either has changed, stop and re-read.
2. Keep the V40 rollback copy: `globevoy-v40/.cache/v40-e3643d8.zip` (the deployed package) or `aws lambda get-function --function-name globevoy-recommendations --qualifier 40`. Never committed.

Deploy:
3. Package the **merge commit** of this pull request on `main` with `node ops/release/package-backend.cjs --output <name> --enable-production-accounts` and compare it with V40: only the week 1 backend files and the manifest may differ.
4. `update-function-code` on `$LATEST` with `--revision-id` set to the revision read in step 1; wait for `LastUpdateStatus=Successful`.
5. Publish **version 41** with a description naming the commit. **Do not change any setting**: the hash must still be `371847fdb5f3f5fa`. Every week 1 setting stays absent (off).
6. Smoke: three controlled searches (`ops/live/live-search-check.mjs`); Ignav ledger counters rise by the requests sent; no `ignav-quota-unavailable`. The website is not redeployed.

Acceptance (24 h): 0 new errors; p95 latency and Ignav requests per search no worse than the previous 24 h; quota outcomes only `ok`.

Rollback (code): upload the V40 zip to `$LATEST` with the revision guard, confirm CodeSha256 `/quFrx…+Q=`, smoke test. Traffic goes to `$LATEST`, so this takes effect immediately; no alias change is needed.

### Deployment record, 3 December 2026 (step C)

| Check | Result |
|---|---|
| Before | `$LATEST` CodeSha256 `/quFrx…+Q=` (V40), 57 settings, hash `371847fdb5f3f5fa`, `LastUpdateStatus=Successful` |
| Package | merge commit `5923702`, `package-backend.cjs --enable-production-accounts`; zip CodeSha256 `mdyQZPWvMWF7ZbXsusF52dez3KTygGLP8hXjTvJZ75A=`. Against the V40 package: 4,475 → 4,476 files; differences only `launch-manifest.json`, `fare-map-optimizer.js`, `ignav-live-fares.js`, `verification-session.js`, `generated-tour.js`, `ignav-quota.js` and the new `flight-quality-rule.js` |
| Upload | `update-function-code` with `--revision-id`; `function-updated-v2` reached; status `Successful`, handler `src/lambda.handler` |
| Settings | hash still `371847fdb5f3f5fa` (57 keys): no setting changed |
| Version | **41** published (`--code-sha256` guard), description "main-5923702 week 1 (GV-REC-CHECKPOINT-1), all week 1 flags off" |
| Smoke (10:34–10:35 UTC, `live-search-check.mjs`, Toronto) | C$2,500 × 1: 2 trips (Mexico City > Guatemala City; Mexico City), search 1.6 s, page 19.1 s (first call after the upload: cold start). C$1,500 × 2: 1 trip (Winnipeg), page 1.8 s. C$4,000 × 2: 3 trips (Lisbon > Budapest at 85% of budget), page 2.0 s |
| Ignav ledger | billing 408 → 416, daily 127 → 135: **+8**, equal to the 8 `fare-sent` log events (20 further fares were shared-cache hits, no request) |
| Logs (window of the smoke) | 0 `ignav-quota-unavailable`, 0 `ERROR`, 0 timeouts |

**Rollback** remains the V40 zip (above). Step D (`dedupe-stable`) is the next approval, after the 24 h acceptance.

Rollback (settings, steps D and later): `ops/release/activate-week1.cjs --step <step> --deactivate --expected-code <V41 sha256> --approved`, or a read-merge-write with a revision guard for other keys. Cap: `IGNAV_QUOTA_ENABLED=off`.

## 6. Checkpoint steps (in order, each a separate approval)

| Step | Action | Acceptance criteria | Rollback |
|---|---|---|---|
| **A. Compliance** | `PRICE_INDEX_STORAGE` and `PRICE_INDEX_PLANNING` off. The owners decide whether the catalogue and best-use top-up settings stay on | No Price Index read or write in CloudWatch for 24 h; searches complete; 0 errors | Restore the two settings |
| **B. Spending cap** | Section 4 | Fingerprint matches; a stop row stops Ignav calls and searches still return; counters rise per request | Section 4 |
| **C. Deploy week 1, everything off** | Section 5 | 24 h: 0 new errors; p95 latency and Ignav requests per search unchanged | Section 5 |
| **D. First settings** | `FARE_MAP_DEDUPE_ROUTES=on`, `FARE_MAP_STABLE_RESULTS=on` with `node ops/release/activate-week1.cjs --step dedupe-stable --activate --expected-code <V41 sha256> --approved` (`--dry-run` first). The tool changes only those two keys, prints names and hashes only, uses the revision guard, refuses other code and refuses `FARE_MAP_SHORT_TRIPS` on | 48 h: 0 pages with a duplicate route; the same search on the same day gives the same trips; requests per search not higher; 0 budget violations | Same command with `--deactivate` |

**Checkpoint 2** (after D has held for 48 h), one at a time: `FARE_MAP_MEMBER_FILL=initial` (`--step member-fill`), then `FARE_MAP_LAYOVER_RULE=on` (`--step layover-rule`) with `stopoverOpportunities` counted.

**Layover rule, targeted offline tests** (`tests/backend/layover-rule-scenarios.test.cjs`, because the benchmark only had direct flights): connection boundaries (240 min normal, 241 rejected, 1,439 rejected, 1,440 a stopover); overnight and UTC-offset connections; two stops; impossible times; ground time derived from totals; the 15% direct-flight boundary; stopover listing. Also the full Ignav live-fare path for round trips Sydney–London, Dubai–New York, Mexico City–Madrid, Singapore–Los Angeles and London–Vancouver: the short connection is chosen, 24 h+ connections are listed as stopovers, and there is no extra provider request. **One defect was found and fixed:** a direct flight exactly 15% dearer was rejected (floating point: 400 × 1.15 = 459.999…). The comparison is now integer-safe. `FARE_MAP_SHORT_TRIPS` stays off until the price work lands.

## 7. After the checkpoint (owner's order)

Each gets its own branch from `main`, per `AGENTS.md`; synthetic fixtures only, flags off, no live provider tests.
1. Shared provider spending guard (`providers/shared/provider-quota.js`, generalised from `ignav-quota.js` with Ignav's keys and fingerprint unchanged; SerpApi caps and a `SERPAPISTOP#` kill switch).
2. Price-basis normalisation: party, per room and per bed prices, normalised before planning.
3. SerpApi Explore and Google Flights Deals adapters.
4. Ignav calendar collector (with `IGNAV_QUOTA_PURPOSE_CAPS=calendar:3500,booking-link:500`).
5. Hotel and hostel improvements.
6. V2 joint optimisation planner.
7. Bradley–Terry recommendation ranking (no restricted supplier data used for training).

## 8. Approvals requested

1. Review and merge of this pull request (no production change by itself).
2. Step A (Price Index off): still awaiting a decision. Step B: quota reactivation on V40, **approved and done 3 December** (section 4).
3. Step C, controlled production deployment with every setting off: **approved and done 3 December** (version 41, section 5).
4. Step D, 24 h after C passes (from 10:35 UTC, 4 December), then 48 h before checkpoint 2.
