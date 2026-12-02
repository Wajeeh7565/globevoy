# GV-REC-AVAILABILITY-004: member recommendation availability (feature-flagged)

Follows [GV_REC_AVAILABILITY_003.md](GV_REC_AVAILABILITY_003.md). Branch `gv-rec-availability-004`, based on `main` 534df32, whose engine is identical to the production code in 3b0a292 / V37. Status: **ready for review. Not deployed. The flag is off by default.**

## Change

`FARE_MAP_MEMBER_FILL` = `off` (default) | `initial` (A) | `refill` (B) | `on` (C = A + B). It only affects member pages (`poolShow` > 1) that use the verification session. Guest pages run exactly the same code as before.

| Mode | What changes (`backend/services/domain/tours/generated-tour.js`, pool loop) |
|---|---|
| `initial` | The Toronto policy's lead round (head, the most confident affordable trip, and a third pick) is kept, and on member pages it is widened to `want` + 2 with the next most confident trips projected to fit. Each added trip is admitted only while every trip in the round, the original picks included, still fits the remaining sends at its **maximum** cost. The original picks are admitted exactly as before. |
| `refill` | When a member check finishes (pass or fail), the next trip starts as long as the trips passed plus the checks still running are fewer than 3. This replaces the guest rule "stop refilling after the first pass". It is rolling: a refill starts as soon as one check ends, without waiting for the slowest check in the round. If no trip in the queue is projected to fit, the refill may take a trip that realistically fits. |
| both | A trip's maximum sends = every flight leg plus **two** Nuitée quotes per stay, because the cheapest-room retry is a new request in production (`rateCache` is never read). Checks that member fill adds (extra first-round trips, refills) count every trip in flight at this maximum. The member queue is de-duplicated by route (see the defect below). |

Unchanged: the cap of 20 requests (enforced per send by `beginSend`), the 15 s deadline, the 6 s late-start guard, at most 8 checks, the supplier concurrency (in flight never exceeds the first round's width), the exact 90% gate, private-room and hotel-quality rules, Nuitée containment (`GV_HOTEL_RECOMMENDATIONS_PAUSED` still returns 503), and the rule that only live-verified trips are shown. No trip is ever added to reach three.

### Pre-existing defect found

On some member pages the pool held the same route twice (same cities, dates and price). It was checked twice, spending 2–4 sends, and **shown twice**. Example from an offline run at C$2,000 with the flag off: `guatemala-city-gt` appeared as both Lowest Cost and Something Different. With the flag on, the member queue is de-duplicated. With the flag off, behaviour is unchanged (the defect stays). See the measured duplicate rate below.

## Tests

- In `tests/backend/verification-stage1.test.cjs` (registered in `scripts/run-tests.mjs`), 4 new tests:
  - with the flag off or unset, member and guest pages are identical, and guest checks are identical with the flag on (C$1,500, C$2,000 and C$3,000, 1–2 adults);
  - `initial` widens the lead round to 5 when sends allow, and at the cap of 20 the first round's maximum cost stays within 20;
  - `refill` handles the production case "an early pass, then an early failure": it refills, keeps trips distinct, stays at 3 or fewer trips, 8 or fewer checks and 20 or fewer sends;
  - `on` never shows trips over the 90% gate, adds no extra checks when every trip passes, and with a cap of 9 sends it stays at 9 or fewer and leaves no check cut off midway.
- Offline harness additions in `tests/performance/recommendation-investigation.cjs` (profile runs only, all off by default): `BENCH_SUPPLIER_SLOW`, `BENCH_TIMEOUT_PCT` and `BENCH_HOTEL_RETRY_SENDS=1`. The last one makes the cheapest-room retry a new send, as it is in production.
- `tests/performance/member-fill-aggregate.cjs` summarises the matrix.

## Offline evaluation

**Setup:**
- The production configuration is taken from the live Lambda's own `FARE_MAP_*` and `NUITEE_*` settings (V37). The Opportunity catalogue is off, the hotel Price Index and hotel-price memory are not loaded, and flight learning is off.
- The cheapest-room hotel retry is counted as a new send (`BENCH_HOTEL_RETRY_SENDS=1`).
- `BENCH_LIVE_PROFILE=prod` calibrates live outcomes from production logs. It includes 24% guard rejections, flights at a median 1.5× the plan, and the measured Nuitée latency distribution. Time is scaled by 0.4, and latency below is reported in production seconds.
- Scope: Toronto at C$700, 1,000, 1,200, 1,500, 2,000, 3,000, 4,000, 6,000 and 10,000; 1 and 2 adults; 3 profile seeds.
- Three scenarios:
  - `normal`;
  - `slow` (suppliers 1.5× slower; deadline unchanged);
  - `timeout` (10% of flight legs and stays hang for 8 s and then return nothing).
- 162 searches per variant, each with a guest page and a member page.
- `noise` is a second baseline run with identical code. It measures run-to-run variance: member pages are deterministic, and guest pages differ in about 10 of 162 cases because of real-time scheduling.

Scripts: `.cache/mf/run.sh` (local, not committed) and `node tests/performance/member-fill-aggregate.cjs <dir>`.

### Signed-in (member) pages, all scenarios

Trips are counted as distinct routes. The baseline's duplicate route counts once.

| Variant | Avg trips | 0 trips | 1 | 2 | 3 | Multi-city pages | Multi-city share of trips | Avg / p95 latency | Avg / max requests | Budget violations | Pages with a duplicate |
|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline (`off`) | 1.0 | 41.4% | 26.5% | 24.1% | 8.0% | 27.8% | 39.4% | 11.5 / 15.7 s | 7.9 / 18 | 0 | 4 |
| noise (`off` again) | 1.0 | 41.4% | 27.2% | 23.5% | 8.0% | 27.8% | 39.0% | 11.5 / 15.7 s | 7.9 / 18 | 0 | 4 |
| **A `initial`** | **1.1** | **40.1%** | 22.2% | 25.9% | **11.7%** | 27.8% | 35.0% | 11.4 / 15.8 s | 8.3 / 18 | 0 | 0 |
| B `refill` | 0.9 | 43.8% | 29.0% | 22.8% | 4.3% | 24.7% | 34.5% | 11.5 / 15.7 s | 7.0 / 14 | 0 | 0 |
| C `on` | 1.0 | 41.4% | 27.8% | 21.6% | 9.3% | 27.8% | 38.8% | 11.5 / 15.7 s | 7.9 / 18 | 0 | 0 |

### Members by budget: average trips (pages with 3 trips)

| Budget (C$) | Baseline | A `initial` | B `refill` | C `on` |
|---|---|---|---|---|
| 700 | 0 | 0 | 0 | 0 |
| 1,000 | 0.3 | 0.3 | 0.3 | 0.3 |
| 1,200 | 0.6 (0%) | **0.8 (11%)** | 0.6 | 0.8 (11%) |
| 1,500 | 0.7 (0%) | **1.1 (0%)**, empty 39% → 33% | 0.7 | 1.0 |
| 2,000 | 1.7 (17%) | **2.1 (39%)** | 1.8 (22%) | 2.1 (39%) |
| 3,000 | 1.2 | 1.2 | 1.0 | 1.0 |
| 4,000 | 1.4 | 1.4 | 1.3 | 1.3 |
| 6,000 | 1.7 | 1.7 | 1.3 | 1.4 |
| 10,000 | 1.2 | 1.2 | 0.9 | 1.0 |

B was measured in the previous run (`run3`), whose baseline is the same.

By scenario, A's member averages are: normal 1.6 → 1.8, slow 0.3 → 0.3, timeout 1.0 → 1.2.

### Guests

Guest pages are unchanged in every mode: 0.6 trips on average, 42–43% empty, the same latency and requests. Of 162 cases, 7–10 guest pages differ from the baseline under every variant, including the noise run with identical code. That is real-time scheduling noise, not a regression. No variant reduced guest trips beyond the noise run's own 1 case.

### What the iterations showed

1. **First design (plain tier order instead of the lead picks): worse.** At C$2,000 it showed 0.9 trips against 1.7, with 22% empty pages. Dropping the lead round also dropped its confidence-based picks, and tier order checked trips likely to fail on hotel prices.
2. **Maximum-cost accounting for every trip: worse at large budgets.** At C$6,000 it gave 1.3 trips against 1.7, and at C$10,000 0.9 against 1.2. 3–4 city trips at up to 10 sends each leave room for only two checks under the cap. The final design applies the maximum to the checks member fill adds, and leaves the original picks as they were.
3. **Rolling refill (B) gains nothing.** Hotel quotes take 5–9 s (production profile), so failures arrive after the 6 s late-start guard has closed. When refill does start a check, it takes requests from later rounds. Increasing concurrency did not come for free: B and C used up to 18 requests and still lost trips at C$3,000 and above.

### Recommendation

**Enable `FARE_MAP_MEMBER_FILL=initial` (A) only.**
- It helps signed-in searches in the Toronto policy band where the production problem was seen (C$1,200–2,000: +0.2 to +0.4 trips per page; three-trip pages at C$2,000 rise from 17% to 39%).
- It is identical elsewhere.
- It adds about 0.4 requests per member search on average (maximum still 18 of 20), with no latency change and no budget violations.
- It removes duplicate routes from member pages.

Do not enable `refill` or `on`.

Expected effect in production: smaller than offline. In production, 2 of 3 checks often fail on hotel prices (GV-REC-AVAILABILITY-003); the profile passes more. A raises the number of trips checked in the first round from 3 to 4–5, so it should still help, but it cannot overcome the price gap (see `GV_REC_V2_STRATEGY.md`). C$700–1,000 stay empty: that is a planning and price problem, not a verification one.

## Release plan (for review; no production change has been made)

1. **Review and merge** branch `gv-rec-availability-004` (flag off by default). With the flag unset, behaviour is identical: the tests prove it, and the offline baseline confirms it.
2. **Deploy** using the existing backend runbook (`docs/recs-v2/PRODUCTION_DEPLOYMENT_AND_ROLLBACK.md`), with the flag absent. Check that `gv-verification-invocation` member records still match the previous version's shape.
3. **Enable** `FARE_MAP_MEMBER_FILL=initial` as a single environment change with read, merge and revision guard, nothing else changed, and publish a new version. This is a separate owner approval.
4. **Monitor for 48 hours or 30 member searches**, whichever comes later. Read-only CloudWatch query on `gv-verification-invocation` with `audience=member`:
   - `verifiedShownCount` by budget band, compared with the 30 days before;
   - sends per search (maximum 20) and the 95th-percentile `elapsedMs`;
   - no `stopReason` increase;
   - guest records unchanged.
5. **Roll back** by removing `FARE_MAP_MEMBER_FILL` (or setting it to `off`) and publishing a version. No data migration is involved.

## Checks run

- `npm run test:repo`: PASS.
- `npm run test:backend`: PASS (58 commands), including the 30 tests in `verification-stage1.test.cjs` (4 new).
- `npm run test:performance`: PASS (5 commands).
- No existing failures were seen. No assertions were weakened and no expected hashes were changed.
