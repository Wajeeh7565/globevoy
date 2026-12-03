# GV-REC-CHECKPOINT-1: first implementation checkpoint (for review)

Prepared 3 December 2026. **Status 3 December, 09:30 UTC.**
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

## 5. Production deployment and rollback procedure (step C)

Before deploying:
1. Confirm `$LATEST` is still **V40**: CodeSha256 `/quFrx1qFWsXU5t+hT8ptHYM47YGj+q46a6WqIOxK+Q=`. If it has changed, stop and re-read. (V40 replaced V39 on 3 December for the quota hotfix. Week 1 therefore deploys as V41.)
2. Save the rollback copy to `.cache/rollback-pre-checkpoint1/` (never committed): the V39 code zip from `aws lambda get-function --qualifier 39` and its configuration.

Deploy:
3. Package the merged commit of this pull request with `ops/release/package-backend.cjs`.
4. `update-function-code` on `$LATEST` with `--revision-id` set to the revision read in step 1, then wait for `LastUpdateStatus=Successful`.
5. Publish version 40 with a description naming the commit. **Do not change any setting**: the settings hash must still be `036da4d74d3b9d06`.
6. One smoke search signed out and one signed in. The website is not redeployed.

Acceptance (24 h): 0 new errors; p95 latency and Ignav requests per search no worse than the previous 24 h.

Rollback (code): upload the previous version's zip to `$LATEST` with the revision guard (V40 for week 1: `aws lambda get-function --qualifier 40`), confirm its CodeSha256, smoke test. The V39 zip (`SeZmdd…b7I=`) stays saved locally, but V39 lacks the quota hotfix, so do not roll back to it while the quota is on. Because traffic goes to `$LATEST`, this takes effect immediately; no alias change is needed.

Rollback (settings, for steps A, B and D): read, merge and write with a revision guard, removing or restoring only the named keys.

**Rollback copy and package, prepared 3 December** (local `.cache/`, never committed):
- `.cache/rollback-pre-checkpoint1/globevoy-recommendations-v39.zip`: downloaded from V39; its SHA-256 is `SeZmdd…b7I=`, the same as V39. V39 has no generated activity configuration, so the new package needs no `--activity-config`.
- Preview package of `39d4368` (`node ops/release/package-backend.cjs --output <name> --enable-production-accounts`): 4,476 files, handler `src/lambda.handler` (same as production). Against V39 it differs only in the six backend files of this pull request, the new `flight-quality-rule.js` and the manifest. (Two other files differ only in line endings: V39 was built from a CRLF checkout.) **Repackage from the merge commit** after the pull request is merged and deploy that.

## 6. Checkpoint steps (in order, each a separate approval)

| Step | Action | Acceptance criteria | Rollback |
|---|---|---|---|
| **A. Compliance** | `PRICE_INDEX_STORAGE` and `PRICE_INDEX_PLANNING` off. The owners decide whether the catalogue and best-use top-up settings stay on | No Price Index read or write in CloudWatch for 24 h; searches complete; 0 errors | Restore the two settings |
| **B. Spending cap** | Section 4 | Fingerprint matches; a stop row stops Ignav calls and searches still return; counters rise per request | Section 4 |
| **C. Deploy week 1, everything off** | Section 5 | 24 h: 0 new errors; p95 latency and Ignav requests per search unchanged | Section 5 |
| **D. First settings** | `FARE_MAP_DEDUPE_ROUTES=on`, `FARE_MAP_STABLE_RESULTS=on` with `node ops/release/activate-week1.cjs --step dedupe-stable --activate --expected-code <V40 sha256> --approved` (`--dry-run` first). The tool changes only those two keys, prints names and hashes only, uses the revision guard, refuses other code and refuses `FARE_MAP_SHORT_TRIPS` on | 48 h: 0 pages with a duplicate route; the same search on the same day gives the same trips; requests per search not higher; 0 budget violations | Same command with `--deactivate` |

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
2. Step A (Price Index off). Step B: quota reactivation on V40 (section 4).
3. Step C, controlled production deployment with every setting off.
4. Step D, 24 h after C passes.
