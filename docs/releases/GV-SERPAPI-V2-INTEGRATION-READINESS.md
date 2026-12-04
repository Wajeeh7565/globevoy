# GV-SERPAPI-V2: readiness for SerpApi in Hybrid V2 (inventory for the next assignment)

**Status:** inventory, 4 December 2026. Gaps 1-4 are now closed by the integration (`GV-SERPAPI-V2-INTEGRATION.md`); SerpApi stays disabled.
- Nothing is changed here, no key or setting exists, and no request was made.
- The earlier research and trials are reused, not repeated.
- **Prerequisite:** the V45 baseline is validated first (`GV-REC-V2-V45-RELEASE.md`).
- **Not covered:** destination discovery, city intelligence and dynamic gateways belong to Codex's GV-V2-DISCOVERY-002 and are out of scope here.

## 1. What already exists (merged, off by default)

| Component | Role | Tests |
|---|---|---|
| `providers/flights/serpapi/serpapi-client.js` | One request path. Checks the engine's flag, then the spending guard. Uses canonical parameters (shares SerpApi's free one-hour cache) and coalesces identical requests. Has a timeout and a circuit breaker (3 failures → skipped for 60 s). Failures return empty. The key comes from `SERPAPI_API_KEY`, never logged. Responses are not stored | `tests/backend/serpapi-discovery.test.cjs` (13) |
| `serpapi-explore.js`, `serpapi-deals.js` | Adapters for Google Travel Explore (one region per request) and Google Flights Deals. Deals' `average_price` and `discount_percentage` are metadata only; they change no price or ranking | same file |
| `serpapi-quota.js` | Spending guard (`GV-PROVIDER-SPEND-GUARD`). Its own `SERPAPI_QUOTA_*` settings, ledger rows `SERPAPI#`/`SERPAPISTOP#`, and purposes discovery, surprise and prefetch. Independent of Ignav's guard | `provider-quota` tests |
| `domain/discovery/provider-plan.js` | Pure decision per search: origin support, flexible dates, budget pruning, regions worth calling (`SERPAPI_EXPLORE_MIN_NEW`, default 10), per-search spend (`SERPAPI_MAX_USD_PER_SEARCH`, default US$0.05), Deals floor (`SERPAPI_DEALS_MIN_USD`, 400), kill switch, breaker, time left | table tests |
| `domain/discovery/serpapi-discovery.js` | Runs the plan under one deadline (`SERPAPI_DISCOVERY_DEADLINE_MS`, default 5 s, max 8 s). Turns each round trip into two one-way rows at half the per-passenger price, with `estimateOnly` and `source` `serpapi-explore` or `serpapi-deals` | same file |
| `generated-tour.js` (`hybridInputEnv`) | For a verified team V2 search with `PLANNER_V2_TEAM_HYBRID=on`, sets `SERPAPI_DISCOVERY=on` and starts discovery alongside the search. It never blocks (GV-DISCOVERY-NONBLOCKING) | `planner-v2-hands-on-fixes-2` (hybrid gate) |
| `planner-v2/fare-book.js` | Takes `serpapi-*` rows as kind `serpapi`: above cached fares and below fresh calendar cells for the same leg and date. Counts them in `fareBook.serpapi` | fare-book tests |
| `planner-v2/flight-calibration.js` | Can calibrate `serpapi-explore` and `serpapi-deals` separately (`<source>:<ratio>:<sd>`). Today only `travelpayouts-cached:1.89:0.35` is set, so SerpApi rows would be **uncalibrated** | calibration tests |
| `ops/serpapi/quota-policy-template.yml` | IAM for the guard's ledger rows | — |
| `ops/planner-v2/hybrid-readiness.cjs readiness` | Prints whether team mode, hybrid, SerpApi and calendar are on, with no secret values | — |

**Earlier research** (branch `gv-provider-serpapi`, not merged to `main`: `docs/GV-PROVIDER-SERPAPI.md`, `GV-PROVIDER-HYBRID-DESIGN.md`, `GV-PROVIDER-IMPLEMENTATION-PLAN.md`; research closed on 3 December):

| Finding | Measured |
|---|---|
| Explore, Europe | 53 priced destinations in 28 countries per request |
| Explore, Asia | 44 priced destinations in 35 countries |
| Explore, North America (weekends) | 57 priced destinations in 9 countries |
| Explore request time | 2.6–6.5 s |
| Explore price basis | the **party total**: 2 adults cost 1.95–2.05× 1 adult, so a one-adult request gives a per-person estimate |
| Deals | 30 deals in 22 countries from one request, in 0.94 s |
| Deals discount | Google's own claim, never a ranking signal |
| Google Flights against Ignav (one route) | same cheapest price; 6 of 8 itineraries identical |
| Cost per request | about US$0.010–0.025 (Developer plan). The guard's estimate is US$0.015 |
| Free-plan use | 25 of the free plan's 250 monthly searches used |

Resolved in the integration: references to `docs/GV-PROVIDER-SERPAPI.md` (which exists only on that unmerged branch) now point to `GV-SERPAPI-V2-INTEGRATION.md`, which records the permission scope; the research stays on its branch.

## 2. Required settings (each set by the owner, in this order)

| Setting | Purpose | Proposed for the team test |
|---|---|---|
| `SERPAPI_QUOTA_ENABLED=on` and the `SERPAPI_QUOTA_*` billing settings (billing period and start, daily, hourly, `EXPLORE_UNITS`, `DEALS_UNITS`), plus `SERPAPI_CONTROL_TABLE` | Independent spending caps | daily 20, hourly 10, billing as the plan allows (for example 250 on the free plan) |
| Stop row `SERPAPISTOP#<account>` (enabled, with the fingerprint) | Hard stop until written | written after the settings |
| `ops/serpapi/quota-policy-template.yml` attached to the role | Ledger access | — |
| `SERPAPI_API_KEY` (entered by the owner; see 5.2) | Credential | — |
| `SERPAPI_EXPLORE=on` (Deals optional: `SERPAPI_DEALS=on`) | Engine flags | Explore only |
| `SERPAPI_MAX_USD_PER_SEARCH` | Per-search cap | 0.05 (default; 3 requests) |
| `SERPAPI_DISCOVERY_DEADLINE_MS`, `SERPAPI_TIMEOUT_MS` | Time limits | 5,000 (defaults) |
| `PLANNER_V2_DEADLINE_MS` | V2 waits for discovery rows for up to half of this | 7,000 for the test (today 4,000 → 2 s wait, shorter than most Explore calls) |
| `SERPAPI_DISCOVERY` | **Must stay unset globally.** The team gate turns it on per search | unset |

**Rollback, no deploy needed:**
- remove `SERPAPI_EXPLORE` and `SERPAPI_DEALS`;
- or set `SERPAPI_QUOTA_KILL=on`;
- or remove the key;
- `PLANNER_V2_DEADLINE_MS` goes back to 4000.

## 3. Behaviour to keep (already implemented)
- **Timeout and fallback:**
  - Discovery never blocks the search, and a failure or late answer adds no rows.
  - The current engine and the calendar continue unchanged.
  - The breaker stops calls after 3 consecutive failures.
- **Price evidence:**
  - SerpApi rows are `ESTIMATED` and keep `source` `serpapi-explore` or `serpapi-deals`.
  - Every shown trip is still priced live by Ignav (flights) and Nuitée (hotels).
  - A SerpApi price is never shown as a verified price, and never as savings.
- **Candidate pool:**
  - Rows enter the same V2 fare book as cached and calendar fares.
  - They change which trips the planner can consider, never whether a trip passes the live check or the protected budget.

## 4. Permissions for each intended use (to be documented before activation)
The owner reports that SerpApi has granted permission. The written grant is not yet in the repository, and the research recorded every use as unconfirmed. Record the text or reference, and which of these uses it covers:

| Intended use | Needed for | Status |
|---|---|---|
| Planning: use prices to choose candidates per search | Any activation | Reported granted; **record the written scope** |
| Caching within a search (in memory) | Coalescing and the one-hour SerpApi cache | Covered by planning, if the grant says so |
| Storing prices beyond a search (for example the fare map or calendars) | Not planned | Not requested |
| Showing a SerpApi price or Google's "discount" to customers | Not planned (only live prices are shown) | Not requested |
| Analytics: counts and sources per search (no prices) | Validation | Confirm |
| ML or training | Stage 4 only | Not requested |

## 5. Gaps to close in the integration assignment
1. **The spending guard must be required.** Today, with `SERPAPI_QUOTA_ENABLED` unset, the guard does not touch the ledger, so only the per-search cap applies.
   - Because `PLANNER_V2_TEAM_HYBRID=on` is already set, adding a key and `SERPAPI_EXPLORE=on` would start paid requests on team searches **without daily or monthly caps**.
   - **Fix:** the client refuses when the guard is not enabled and configured (fail-closed), with a test.
2. **Key handling.** `SERPAPI_API_KEY` is a plain Lambda setting, while Nuitée uses Secrets Manager (`NUITEE_SECRET_ID`). Fetch the key from a secret through `getKey` (a secret ID setting plus an IAM read of that one secret), so no key value sits in the configuration.
3. **Calibration of SerpApi rows.** Explore and Deals rows are half a round trip, so they are probably below the live one-way price.
   - Until it is measured, plan them with a conservative calibration (for example `serpapi-explore:1.3:0.4`), not uncalibrated.
   - Measure it in the team searches: the planned SerpApi legs against Ignav live on the same legs, through the validation tool and the analytics leg sources.
   - The global 1.89 for cached fares is unchanged.
4. **Source-specific evidence in logs.** Add per-leg sources (cached, calendar, SerpApi) to the `planner-v2` `planned` summary, so the report can tie live outcomes to the price source.
5. **Merge the research record** (see section 1) so the permission and measurements are on `main`.

## 6. Regression testing and rollback for the integration PR
- **Tests:**
  - the existing SerpApi suite (13), the hybrid gate and the discovery non-blocking tests;
  - new tests for fail-closed guard, key from secret, calibration of SerpApi sources, and per-leg sources in the summary;
  - `runV2` with SerpApi rows and calendar rows together: SerpApi rows are calibrated with their own setting, calendar rows stay uncalibrated, cached rows stay at 1.89.
- **Checks:** `npm run test:repo` and `npm test`.
- **Activation sequence (each step approved):**
  1. guard settings and stop row;
  2. IAM;
  3. secret;
  4. `SERPAPI_EXPLORE=on` and `PLANNER_V2_DEADLINE_MS=7000`;
  5. 2–3 team searches, read with `ops/planner-v2/validation-report.cjs` (`fareBook.serpapi`) and `diagnostics.serpapiDiscovery`.
- **Cost of the test:** at most US$0.05 per search, about US$0.15 for 3 searches, inside the guard caps.
- **Rollback:** the settings in section 2 (immediate). For code, the previous published Lambda version.
