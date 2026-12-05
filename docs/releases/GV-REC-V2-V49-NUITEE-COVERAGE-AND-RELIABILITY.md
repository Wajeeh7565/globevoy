# GV-REC-V2-V49 task C: Nuitée coverage audit and rate-request reliability

**Status:** offline audit and an offline-tested fix. No Nuitée request was made. No setting, quota or budget was changed.

**The fix is behind `NUITEE_RATE_DEADLINE`.** It is off by default, so merging this branch changes nothing in production until the owner approves a live check.

**Evidence used:**
- The read-only fare snapshot of 29 November 2026, which holds the 467 Price Index summaries and the hotel price memory (counts only).
- The V48 audit snapshots of 4 December: Toronto fare classes, the market-code reconciliation and the non-secret production flags.
- The V48 validation logs: 30 Nuitée rate sends across phases B and C.

**Live table and settings re-read on 5 December 2026 (read-only; keys, write times and expiry only, no summary content):**
- **`PRICE_INDEX_RETENTION_DAYS` is not set** in version 48 (identical to `$LATEST`), so the default of 35 days applies.
- **The table holds 467 Price Index items.** All were rewritten on **28 November 2026 at 04:56 UTC**, after the 29 November snapshot's `collectedAt` values. All carry the same expiry.
- The command in section 1 re-runs the audit on a new snapshot.

## 1. Price Index summaries (restricted data; counts only)
**Command:** `node ops/nuitee/accommodation-coverage-audit.cjs --snapshot <fare-snapshot.json.gz> --classes <dest-classes.json> --reconcile <reconcile.json> --flags <prod-flags.json> --now <iso>`. It prints counts and city codes, never a price.

| | Count |
|---|---:|
| Summary rows | 467 |
| Distinct city IDs | **467** (no duplicates) |
| Source | `nuitee-prices-hotels` for all rows |
| Collected | all **27 November 2026, 11:40:04 UTC** (within 54 ms) |
| With a well-reviewed 3–4-star level | 459 |
| City is a production-eligible destination market (Toronto excluded) | **295** |
| City is in the registry but not eligible (including Toronto) | 80 |
| City is in the dynamic catalogue (outside the registry) | 92 |
| City matches nothing | 0 |

**What the rows are:**
- **The 467 are 467 valid cities,** but only 295 of them are eligible destinations. The rest are 80 registry cities that are not eligible and 92 dynamic-catalogue cities.
- **They were written in one store load.** `collectedAt` is the time of that write, not necessarily when the prices were observed: the refresh tool can load earlier pilot files with `--from-pilot`. The observation dates are therefore not certain.

**Expiry:**
- **Live table, read 5 December:** every summary expires at **2 January 2027 04:56 UTC**, which is 1 January at 23:56 Toronto time. They all go at the same moment. The snapshot's earlier figure of 1 January 11:40 UTC came from the 27 November write; the store was reloaded on 28 November.
- After that the search ignores them and falls back to the hotel price memory and regional ratios.
- **Retention confirmed:** `PRICE_INDEX_RETENTION_DAYS` is unset in production, so the default of 35 days applies.

**Use today:**
- The production flags read on 4 December show `PRICE_INDEX_STORAGE=on` and `PRICE_INDEX_PLANNING=on`. The search therefore reads the summaries as a planning level and date shape.
- `docs/GV-HOTEL-PRICE-INDEX.md` still says Nuitée has not confirmed storage terms. See section 5.

## 2. Accommodation evidence for the 412 eligible destination markets
Four kinds of evidence, counted separately. A market can have any combination.
- **Mapping:** a static Agoda city mapping.
  - Nuitée has **no stored city mapping**. `nuitee-city-catalogue-evidence.json` has 0 records, and every live request resolves the city by name and country.
- **Supply:** the Agoda summary shows at least 5 well-reviewed 3–4-star hotels.
- **Estimate:** an unexpired Price Index summary.
- **Live:** the hotel price memory, meaning the city has been checked live and its ratio learned.

| Cohort | Markets | Mapping | Supply | Estimate | Live | Supply without estimate | None of the four |
|---|---:|---:|---:|---:|---:|---:|---:|
| All eligible | 412 | 412 | 338 | 295 | 100 | 61 | 0 |
| Ignav: no Toronto fare | 163 | 163 | 118 | 93 | 15 | 31 | 0 |
| Ignav: outbound only | 44 | 44 | 37 | 34 | 8 | 5 | 0 |
| Ignav: two-way | 205 | 205 | 183 | 168 | 77 | 25 | 0 |
| Estimate-only registry rows with a return fare | 40 | 28 | 20 | 11 | 2 | 12 | **11** |
| Dynamic rows with a return fare and supply | 29 | 0 | 29 | 17 | 1 | 12 | 0 |

**Reading the table:**
- **The calendar plan (task B) targets the 163 no-fare markets.** For these, hotels are a smaller gap than flights:
  - 118 have hotel supply and 93 already have a planning level;
  - only 15 have live hotel evidence.
- **Live evidence is thin everywhere:** 100 of 412 markets.
  - It grows only through live checks of trips people actually see. **It is not collected separately, and should not be.** The strategy does not permit a Nuitée price cache for cost efficiency.
- **Estimate-only rows:** 11 of the 40 with a return fare have no accommodation evidence of any kind. They should not be promoted on fares alone.
- **Dynamic rows:** all 29 have supply by construction, and 17 have a planning level.

**Data-quality finding (affects ranking today).** The Agoda summary is keyed by city code, and the optimizer looks it up by market code only (`cityAccommodation`).
- **17 eligible markets have no entry under their market code.**
- **At least 6 have supply under another code:**
  - Beijing PEK → BJS;
  - Shanghai PVG → SHA;
  - Montreal YUL → YMQ;
  - Reykjavik KEF → REK;
  - Washington DCA → WAS or BWI;
  - Dakar DSS → DKR.
- **The effect:** these cities get the default hotel quality (0.35) and a stay-tier cap of 0, as if they had no good hotels.
- **The fix is a separate change** (a lookup through metro and airport codes). It is not part of this branch.

## 3. The three rate timeouts that emptied the V48 C$3,000 page
**What every rate request sends:**
- a city-name search (`cityName` + `countryCode`), with `limit: 20`, `maxRatesPerHotel: 1`, `roomMapping: true` and `includeHotelData: true`;
- **`timeout: 10`, Nuitée's own supplier-search limit in seconds.**

The client aborts at 12 s (`RATE_TIMEOUT_MS`).

**Measured (27 sends in the V48 logs):**

| | Phase B (C$2,500 / C$3,000) | Phase C |
|---|---|---|
| Replies | 12 | 10 |
| Reply time, excluding two cache-fast replies | 3.8–10.9 s; most 9.5–10.9 s | 6.2–11.3 s; most 9.7–11.3 s |
| Client timeouts (12 s) | **3** (C$3,000: Porto→Madrid, Mexico City, Lisbon→Cairo) | 0 |
| Cancelled by the search deadline | 2 | 0 |
| Provider errors or 429s | 0 | 0 |

**Finding:** replies cluster just above 10 s, which is the provider's own search limit. Nuitée waits for its suppliers for up to 10 s and then needs 0–1.3 s, sometimes more, to build and send a reply with hotel data and room mapping for up to 20 hotels. With the client limit at 12 s, any reply that needs more than about 2 s after the provider's limit is aborted, and the hotels it found are lost.

**The factors checked:**

| Factor | Finding |
|---|---|
| Payload size and hotel IDs | Reply size was not logged; it is now (`responseBytes` per stay). The search is by city name, not hotel IDs (see section 6) |
| Latency | Bounded by the provider's 10 s limit, not by our network. Two replies in 0.2 s were provider cache hits |
| Concurrency and rate limits | Up to 5 Nuitée requests started together (prefetch plus final pass over 2–3 trips). No 429. Phase C had the same pattern and no timeout, so concurrency is not shown to be the cause |
| Market resolution | Name and country resolution happens inside the provider's time; it cannot be measured separately from the logs |
| Connection reuse | Node's `fetch` keeps connections alive within a warm Lambda. With 5 requests to one host at once, TLS setup is a few hundred ms at most, not seconds |
| Deadline allocation | **This is the cause.** The provider is given 10 s of a 12 s client window, inside a 22 s live-check deadline |
| Bounded retries | **Not added.** A retry after a 12 s timeout needs about 10 s more, which the 22 s deadline cannot hold alongside the flights. Each retry is also another counted request |
| Partial success | Already per stay: a stay without a live rate keeps its estimate and is not marked live. The page shows only trips whose hotels are all live. That rule is unchanged |

## 4. The fix (`NUITEE_RATE_DEADLINE=on`, off by default)
**Changes:**
- `backend/services/providers/stays/nuitee/nuitee-rate-deadline.js` (new) and `nuitee-hotel-708c.js` `postJson`:
  - Nuitée's search limit is set to `floor((client limit − 3.5 s) / 1 s)`. A 12 s client limit gives an 8 s provider limit, so the reply arrives with about 4 s of margin.
  - **No limit is raised.** The provider limit is capped at the request's own 10 s. The client limit stays at 12 s, or the search's remaining live-check time when that is less.
  - When the remaining time cannot hold a 4 s provider search, **the request is not sent**. It is not counted against the search's request cap or the provider, and the stay reports `rates-insufficient-time` instead of a generic error.
- `nuitee-live-stays.js`:
  - per-stay rows add `responseBytes` and `providerTimeoutS`;
  - `rates-insufficient-time` is reported by name.
- The prefetch cache key is unchanged (the request as built), so a prefetched reply is still reused.

**Tests:** `tests/backend/nuitee-rate-deadline.test.cjs`, 7 tests.
- the plan arithmetic, with no limit raised;
- switched off: unchanged body and limits;
- switched on: 8 s inside 12 s, with the cache key unchanged;
- no send and no count when too little time is left;
- a stay that still times out keeps its estimate and is not labelled live, while the other stay is live;
- the reason is reported by name.

The existing 28 tests in `nuitee-live-stays.test.cjs` pass unchanged.

**Expected effect:**
- Typical replies arrive at about 8–9 s instead of about 10–11 s.
- A 12 s abort needs more than 4 s of provider overhead instead of 2 s.

**Trade-off:** suppliers that answer Nuitée between 8 and 10 s are left out of the reply, so a stay may get fewer hotels or a slightly higher price. **This is not verified.** The live check below measures it.

**Live check (needs approval):**
- **Phase 1:** the same two V48 searches (C$2,500 and C$3,000, Toronto) with the switch on, in a fresh browser session (no failed-route memory).
- **Limits:** at most 20 Nuitée and 20 Ignav requests in total.
- **Compare with V48:**
  - Nuitée reply times;
  - timeouts;
  - hotels returned per stay, from the `rows` reason and count;
  - the hotel prices of trips shown in both.
- **Pass:** no rate timeout; median reply ≤ 9.5 s; no trip lost because a stay found no offer that V48 found.

**Rollback:** unset `NUITEE_RATE_DEADLINE`. Nothing else depends on it.

## 4a. Experiment: the 8 s provider deadline (prepared; needs owner approval to run)
**Question:** does `NUITEE_RATE_DEADLINE=on` (provider limit 8 s inside the unchanged 12 s client limit) reduce timeouts and latency **without losing hotel coverage**? Faster replies never count in its favour if coverage drops.

**What is measured, from production analytics only:** the `gv-verification-invocation` log line. No provider content is stored, and the results are internal, not for publication.

| Metric | Source in the event |
|---|---|
| Timeout frequency | `usage.nuitee.timedOut / sends`; stays with outcome `rates-timeout` |
| Hotel availability | `attempts[].stayAvailability[].hotels`: hotels in the reply. **New in this branch**, counts only |
| Returned offers | `stayAvailability[].offers` (room types in the reply) and `.usable` (offers that pass the room, fee and market checks). **New**, counts only |
| Priced stays | `stayOutcomes` equal to `ok` |
| Verified itinerary success | `verifiedShownCount > 0` per search; verified itineraries per search |
| Latency | Nuitée `providerRequests[].latencyMs` (p50, p90); search `latencyMs` |
| Arm check | `stayAvailability[].providerTimeoutS` is 8 only in the treatment arm |

**Baseline already in hand (V48 logs, 4 December, control arm only):**
- 6 searches, 30 Nuitée sends, 3 timeouts (10%);
- 19 of 22 stays priced; 5 of 6 searches showed a verified itinerary;
- Nuitée latency p50 10.0 s, p90 11.3 s; search latency p50 20.1 s, p90 26.2 s.
- Hotel and offer counts did not exist then.

**Design: paired and alternating (ABBA).**
- **Queries:** one fixed list of 4 Toronto searches, reused in every block:
  - the V48 C$3,000 page whose three stays timed out;
  - a C$1,500 flexible search;
  - a 2-adult search;
  - a 2-city Europe search.
- **Blocks:** A = flag off, B = flag on, run in the order A, B, B, A. Each block runs the 4 queries, so there are 16 searches and 8 per arm.
  - The alternation spreads time-of-day and cache effects across both arms.
  - The rate cache is per search, so nothing is reused between blocks.
- **Switching arms:** set or unset `NUITEE_RATE_DEADLINE` in a revision-guarded configuration update between blocks. Nothing else changes.
- **Ceilings:**
  - Nuitée: at most 20 sends per search (the existing guest cap), so at most 320; rate searches are listed as free within the usage terms.
  - Ignav: 2–10 per search in V48, capped at 160 requests (US$0.32) by setting the daily quota headroom before the run.
- **Minimum evidence for a verdict:** 8 searches and 20 stays with counts per arm. With less, the verdict is `insufficient-evidence`, and a second round of 16 searches is proposed rather than a decision.

**Decision rule** (`ops/nuitee/rate-deadline-experiment.cjs`, tested):
- **Accept** only if every coverage check holds for the treatment against the control:
  1. median hotels per stay at least 95% of control, and the 10th percentile at least 90%;
  2. median usable offers per stay at least 95%;
  3. stays with zero hotels no more frequent (within 2 points);
  4. priced stays within 2 points;
  5. searches with a verified itinerary within 2 points, and verified itineraries per search at least 95%;
  6. stay timeouts no more frequent;
  7. **and** the treatment is faster at p90 or has fewer stay timeouts.
- **Reject (`reject-coverage-loss`)** if any coverage check fails, however much faster it is.
- **`no-benefit`** if coverage holds but nothing improves.

**Run:**
```
aws logs filter-log-events --log-group-name /aws/lambda/globevoy-recommendations --start-time <block start ms> --end-time <block end ms> --filter-pattern '"gv-verification-invocation"' --output json > control-1.json
node ops/nuitee/rate-deadline-experiment.cjs --arm control=control-1.json --arm control=control-2.json --arm treatment=treatment-1.json --arm treatment=treatment-2.json --out .cache/v49-nuitee-experiment.json
```
Keep the log exports under `.cache/` or outside the repository.

**Rollback:** unset `NUITEE_RATE_DEADLINE`. The new counts are analytics only and need no rollback.

## 5. Allowances, billing and permissions
| Item | What is recorded | Status |
|---|---|---|
| Rate searches (`/hotels/rates`) | Listed by Nuitée as free within the usage terms and a reasonable look-to-book ratio. The team test limit was 40 per validation | Account-specific overage terms are **not confirmed in writing** |
| Price Index (`/prices/hotels`) | US$0.02 a request (Nuitée dashboard, November 2026). Code hard cap: 100 a month (`budget.js`, shared counter; it can only be lowered) | Within the cap |
| Static hotel list (`/data/hotels`) | Free, sandbox key | Storage terms for static content not confirmed |
| Storing Price Index summaries | Production stores and reads them (`PRICE_INDEX_STORAGE=on`, `PRICE_INDEX_PLANNING=on` on 4 December) | **Outstanding:** the repository records no written Nuitée confirmation. The owner should file it, or turn storage off |
| Nuitée prices as a cost-saving cache | Not permitted (`GV_REC_V2_STRATEGY.md`) | Respected: no price is collected or stored beyond the summaries above |

**No recollection and no expansion:**
- Re-collecting all 467 summaries would cost US$9.34 and take five months under the 100-request cap.
- Filling the 61 eligible markets that have supply but no summary would cost US$1.22.
- **Neither is proposed.** Extending the Price Index would expand restricted use.
- **Owner decision before 1 January 2027:**
  - let the summaries expire at 2 January 2027 04:56 UTC (planning falls back to the live-learned and regional levels); or
  - if Nuitée confirms storage in writing, set `PRICE_INDEX_RETENTION_DAYS` to keep the existing summaries longer, with no new requests.

## 6. Hotel mapping expansion proposal (not executed)
**Goal:** search by Nuitée hotel IDs instead of by city name for the markets in the plan. The provider would then skip city resolution, and the reply would cover a known set of hotels.

**Scope:** the 412 eligible markets plus the 29 dynamic rows, 441 cities in all, 20–50 hotel IDs each, chosen across star bands. `hotel-sample.js` already samples this way for the Price Index pilot.

**Cost:**
- `/data/hotels` is listed as free. That is about 441–900 requests with paging, at the provider's rate limit, run from an operator machine.
- Storage is a small JSON of city to hotel IDs (no prices), refreshed quarterly.

**Unknowns:**
1. Whether a 20-ID search is faster than a city-name search. A live A/B on the same stays needs about 10 rate requests, which are free within the terms.
2. Nuitée's terms for storing static hotel IDs.

**Approval needed:** both unknowns before any request is made.

## 7. Files
- `backend/services/providers/stays/nuitee/nuitee-rate-deadline.js` (new)
- `backend/services/providers/stays/nuitee/nuitee-hotel-708c.js`
- `backend/services/domain/live-fares/nuitee-live-stays.js`
- `ops/nuitee/accommodation-coverage-audit.cjs` (new; output goes to `.cache/`)
- `tests/backend/nuitee-rate-deadline.test.cjs` and `tests/backend/accommodation-coverage-audit.test.cjs` (new; registered)
