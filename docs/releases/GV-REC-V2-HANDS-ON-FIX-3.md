# GV-REC-V2-HANDS-ON-FIX-3: fair live verification for multi-city trips

**Status:** for review. Nothing here has been merged, deployed or set, and no provider request was made for this work.

**Unchanged:**
- V2 stays restricted to the owner's account (team mode, one hash).
- SerpApi stays disabled: no key or `SERPAPI_*` setting exists.
- Automatic calendar collection stays off (`IGNAV_CALENDAR_COLLECT`, `IGNAV_CALENDAR_ON_DEMAND` unset; the schedule template stays DISABLED).
- The global flight calibration `travelpayouts-cached:1.89:0.35`.
- Caps and limits: the send cap (`PLANNER_V2_MAX_SENDS`, 20), at most 8 checks, the Ignav quota caps and the US$10 dashboard limit.
- Deadlines: the 22 s live deadline and the 4 s V2 deadline.
- Behaviour: the fallback to the current engine, the flight-quality rules and the protected budget.

## 1. Problem
V2's live-check order (`verification-planner.js`) scored each trip as:

> p(within limit) × value × novelty × **0.5^(stays−1)** / **sqrt(new provider sends)**

The halving per extra stay was measured on 3 December, before hotel prefetch. At that time hotels were quoted after the flights, so multi-stay checks ran out of time. Since V44 (`PLANNER_V2_HOTEL_PREFETCH=on`):
- every stay's hotel request starts with the check (93–197 ms in), in parallel with the flights;
- the live deadline is 22 s.

So the halving no longer describes the cost. Combined with sqrt(sends), a two-city trip needed about 2.6 times the score of a single-city trip to be checked first, and a three-city trip about 6.5 times.

The order matters because the live lane checks V2's first trips first (`PLANNER_V2_LIVE_SLOTS=2`) and refills from the same order.

## 2. Change
**Prefetch model.** With prefetch on, a trip's score is:

> p × value × novelty × **0.9^(stays−1)**

- **Why 0.9:** a trip finishes when its slowest hotel request returns. In the V44 searches, 11 of the 12 Nuitée requests that completed returned in time; one timed out at 12 s. That on-time rate (0.92) is rounded down to 0.9.
- **No per-send charge:** extra legs and stays add no waiting time, and provider spend is already bounded by the send cap and the Ignav quota caps.

**Without prefetch** (and by default in `plan`/`execute`), the old sequential model applies unchanged.

**Code:**
- `v2-optimizer.js` passes `hotelPrefetch` from `PLANNER_V2_HOTEL_PREFETCH`.
- The `planner-v2` log gains `verification: { model, sends }`.

**Files:**
- `backend/services/domain/planner-v2/verification-planner.js`
- `backend/services/domain/planner-v2/v2-optimizer.js`
- `tests/backend/planner-v2-hands-on-fixes-3.test.cjs` (8 tests, registered in `scripts/run-tests.mjs`)
- this document

Ranking, candidate generation, budget rules and the live check itself are unchanged. Destination discovery, city intelligence, gateway selection and candidate generation are Codex's assignment and are not touched here.

## 3. Offline before/after (no paid requests)
**Method:**
- **Code:** V44 (`87dee5c`) and this branch.
- **Fare data:** the production fare map, read-only (DynamoDB `Query`, 100 partitions, cached so every run uses the same rows).
- **Calendar:** the activated Toronto calendar matrix (2,262 cells in the window).
- **Search:** Toronto, 1 traveller, now = 4 Dec 2026 15:00 UTC, calibration 1.89.
- **Not run:** live checks.
- **Result checks:**
  - ranking is identical before and after;
  - with prefetch off the new code reproduces the old order exactly.

**Trip shapes within the limit (all budget-feasible at the planner's confidence)**

| Budget | Limit (US$) | 1 city | 2 cities | 3 cities |
|---|---:|---:|---:|---:|
| C$1,500 | 992 | 19 | 0 | 0 |
| C$2,500 | 1,654 | 335 | 210 | 0 |
| C$3,000 | 1,985 | 6 | 287 | 176 |

For comparison, the V44 searches of 3 December (before the calendar) had:
- C$2,500: 38 two-city trips;
- C$3,000: 435 two-city trips and no three-city trips.

The calendar mainly adds the Lisbon, Madrid, Málaga, Barcelona and Casablanca combinations.

**Verification order.** Each trip is shown as cities (number of stays, provider sends, p, ranking score, planned US$). The first two are the live slots.

- **C$1,500:** unchanged. Fort Lauderdale (1, 3, 0.85, 1.13, 945), then Winnipeg (1, 3, 0.86, 0.86, 926). No multi-city trip fits.
- **C$2,500, before:**
  1. Barcelona
  2. Mexico City
  3. Chicago
  4. Bogotá
  5. Guatemala City
  6. Nashville

  That is 18 sends. **Lisbon–Madrid** (2, 5, 0.90, **1.30**, 1,534) was the best-ranked trip and was **left out**: the six single-city trips filled the 20-send cap.
- **C$2,500, after:**
  1. **Lisbon–Madrid**
  2. Nashville
  3. Cancún
  4. Bogotá
  5. Guatemala City
  6. Barcelona

  That is 20 sends. The other five are single-city trips, chosen for variety (Barcelona moves behind because it resembles Lisbon–Madrid).
- **C$3,000, before:**
  1. Fort Lauderdale (p 1.00, score 0.88)
  2. Barcelona–Lisbon
  3. Las Vegas–Mexico City
  4. Lisbon–Málaga–Casablanca (3, 7, 0.88, **1.32**)

  The best-ranked trip was last, outside the live slots.
- **C$3,000, after:**
  1. **Barcelona–Lisbon** (2, 5, 0.90, 1.27, 1,837)
  2. **Las Vegas–Mexico City** (2, 5, 0.84, 1.08, 1,935)
  3. Fort Lauderdale
  4. Lisbon–Málaga–Casablanca

  The three-city trip stays fourth because it shares Lisbon with the first trip (the existing variety rule), not because of its stays. It is the refill candidate if a slot fails.

**Live slots taken by multi-city trips:**

| Budget | Before | After |
|---|---|---|
| C$1,500 | 0 of 2 | 0 of 2 (none fit) |
| C$2,500 | 0 of 2 | 1 of 2 |
| C$3,000 | 1 of 2 | 2 of 2 |

**Calendar and calibration, on the same replay:**
- All 48 calendar legs in the ranked trips have `calibrated: false` and are planned at the observed calendar price (for example Toronto–Lisbon US$257, Lisbon–Madrid US$54, Madrid–Toronto US$370).
- All 21 cached legs have `calibrated: true` (1.89).
- A regression test checks this through `runV2`.

**Caveat:** planned prices are planner estimates. Whether these trips pass is decided by the live check in the controlled searches below. A capped search (top 12 ranked, 8 checks, 20 sends) is not globally optimal.

## 4. Restricted Nuitée Price Index: **not disabled** (owner decision needed)
**V2 has no Price Index path.** No file in `planner-v2` refers to it, and a test enforces this. Analytics records no Price Index values.

**Read-only findings for the rest of the system:**
- Production `globevoy-recommendations` has `PRICE_INDEX_STORAGE=on` and `PRICE_INDEX_PLANNING=on`. `PRICE_INDEX_COLLECTION` is unset, so no new data is collected.
- The fare-map table holds **467 unexpired Price Index city summaries** (partition `PI#city`). They expire on 2 January 2027.
- **Current engine:** with both flags on, it loads these summaries on every search (`generated-tour.js`, `priceIndexStore.loadAll`). It uses them for hotel planning estimates (`fare-map-optimizer.js`: city level, region level and stay shape).
- **Opportunity catalogue:** the builder (`ops/opportunities/run-after-collector.cjs`) forces both flags on when it builds the catalogue. The catalogue is live (`FARE_MAP_OPPORTUNITY_CATALOGUE=on`).
- **Analytics:** the current engine's diagnostics include booleans and counters (`priceIndex: true/false` per stay, `priceIndexLevelCities`). These are not prices and not percentages.

This conflicts with the standing rule that restricted Nuitée data and the Price Index are not used for estimates. Each of the following is a separate approval:
1. **Settings:** remove `PRICE_INDEX_PLANNING` and `PRICE_INDEX_STORAGE` from the Lambda (revision-guarded, all other settings kept). The current engine then plans hotels from its learned hotel memory and the base model. This takes effect immediately and can be reversed.
2. **Ops code:** stop `run-after-collector.cjs` from forcing the flags, then rebuild the catalogue without the Price Index. This is a separate branch.
3. **Stored data:** delete the 467 summaries now, or let them expire on 2 January 2027. Deletion is permanent.

Nothing was changed for this item.

## 5. Release and rollback (after approval)
- **Release:** deploy as V45 from `main` after merge. No setting changes are needed, because `PLANNER_V2_HOTEL_PREFETCH=on` is already set.
- **Rollback:** redeploy the V44 package (`.cache/v44-87dee5c.zip`, CodeSha256 `lFaOaDhy…zhA=`). V43 and V42 stay published.

## 6. Controlled validation after release approval (3 searches, owner's account)
**Searches:** Toronto, 1 traveller, flexible dates, at C$1,500, C$2,500 and C$3,000. Run them one at a time, at least 2 minutes apart.

**Expected provider use:**
- about 8–12 Ignav requests per search (V44: 10 and 8), so about 30 in all, ≈ US$0.06 at US$0.002;
- about 8–9 Nuitée requests per search.

There is no calendar collection and no SerpApi. The daily Ignav cap (670) and the US$10 limit stay in force. **Stop rule:** stop if the Ignav log shows refusals other than the guard, or unexpected spend.

**Report, per search (from CloudWatch `planner-v2`, `planner-v2-live`, `ignav-usage`, `gv-verification-invocation`, and the analytics CSV):**

| Metric | Source |
|---|---|
| Candidates generated and budget-feasible | `shapes[n].found` / `.fits` |
| Single, two and three-city distribution | `shapes` |
| Verification candidates before and after the fix | `planned` (and `verification.model = prefetch`), compared with section 3 of this document |
| Calendar usage and coverage | `fareBook.calendar`, plus legs from `ignav-calendar` in `planned` / analytics |
| Planned and live price accuracy | analytics `plannedFlightsUsd` / `plannedHotelsUsd` against live, per trip (calibration spread 0.35) |
| Verification success rate | `planner-v2-live.verified[].outcome` (ok / budget / hotels / time limit) |
| Budget utilisation | live total ÷ budget, per displayed trip |
| Recommendation latency | `gv-verification-invocation.latencyMs`; V2 `ms`; check `latencyMs` |
| Provider requests and estimated cost | `ignav-usage.fareRequests`, Nuitée sends, the Ignav ledger (US$0.002 each) |

**What would show the fix works:**
- at C$2,500 and C$3,000 a multi-city V2 trip reaches a live slot;
- its outcome is recorded;
- single-city trips still lead where they are better;
- time-limit outcomes do not rise against V44 (1 of 4 checks per search);
- sends stay at or below the cap.

**Whatever the result:** a multi-city trip that is checked and fails on price is a correct result, not a regression. The planner gives it a fair chance; the live check decides.
