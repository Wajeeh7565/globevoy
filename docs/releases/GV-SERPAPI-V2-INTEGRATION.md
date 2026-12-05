# GV-SERPAPI-V2: SerpApi in Hybrid V2

**Status:** implemented and tested offline, 4 December 2026. **SerpApi stays disabled.**
- No key, secret, setting, IAM policy or stop row exists.
- No SerpApi request was made for this work. The earlier research and trials are reused and were not repeated.
- **Code baseline:** this branch includes `main` at V47 (`c9bdf18`: FIX-3, the calendar origin-key fix and FIX-4).
- **Inventory:** `GV-SERPAPI-V2-INTEGRATION-READINESS.md`.
- **Activation:** `GV-SERPAPI-V2-ACTIVATION-CHECKLIST.md` (section 5 below is the summary), each step approved by the owner. It also needs the written permission scope in section 4.

## 1. What changed

| # | Requirement | Implementation | Test |
|---|---|---|---|
| 1 | Mandatory spending guard, fail-closed | `provider-quota.js` `spec.failClosed` and `serpapi-quota.js`. A SerpApi request is refused (`serpapi-quota-not-enabled` or `-unconfigured`) unless all of these hold: `SERPAPI_QUOTA_ENABLED=on`, `APPROVED=true`, daily, **hourly** and billing limits, `PERIOD=monthly`, `SERPAPI_CONTROL_TABLE`, and the stop row with the fingerprint. Before this change, a disabled guard allowed requests. **Ignav is unchanged** (production fingerprint test holds) | `provider-spend-guard` (13) |
| 2 | Credentials in Secrets Manager | `serpapi-secret.js`: `SERPAPI_SECRET_ID`, plain or JSON (`apiKey`), cached 1 h per instance, never throws or logs. A key placed in the Lambda configuration (`SERPAPI_API_KEY`) is refused (`serpapi-plain-key-refused`). IAM: `ops/serpapi/secret-policy-template.yml` (one secret, read only) | `serpapi-discovery` (secret, gates) |
| 3 | Independent daily, hourly and monthly quotas | SerpApi's own `SERPAPI_QUOTA_*` and ledger rows `SERPAPI#`/`SERPAPISTOP#`, separate from Ignav's. Purpose caps for discovery, surprise and prefetch, plus the per-search cap (`SERPAPI_MAX_USD_PER_SEARCH`, US$0.05) | `provider-spend-guard` |
| 4 | Team-only Explore | The client refuses unless the search carries `SERPAPI_TEAM_SEARCH=on`. Only the hybrid gate sets it (`generated-tour` `hybridInputEnv`), per search, for a verified team account's V2 search with `PLANNER_V2_TEAM_HYBRID=on`. It is never a Lambda setting: a marker found in the configuration is cleared for every non-team search (defence in depth), and the readiness check flags it. The earlier path for public discovery is removed: public use needs a code change and its own approval | `serpapi-v2-integration` (gate), `serpapi-discovery` (`serpapi-not-team`) |
| 5 | Source-specific calibration and uncertainty | See below this table | `serpapi-v2-integration` |
| 6 | Per-leg source attribution | `planner-v2` `planned[].sources` (one entry per leg) and the `serpapi` block (waited ms, arrived, rows). The validation report adds `legSources` per check, `sources` per planned trip and `calendar.serpapiWait`, so live/plan ratios can be computed by source | `serpapi-v2-integration`, `planner-v2-validation-report` |
| 7 | Timeout, late response and fallback | The client keeps its timeout (`SERPAPI_TIMEOUT_MS`, 5 s), breaker and coalescing. V2 gets SerpApi rows separately, with their own bounded wait (section 2). Rows arriving later are dropped: the search logs `arrived: false`, and `diagnostics.serpapiDiscovery` still records the requests and their timing. Errors add no rows; the current engine and the calendar continue unchanged | `serpapi-v2-integration` (late rows), `serpapi-discovery` (errors, breaker) |
| 8 | Shared fare book | See below this table | `serpapi-v2-integration` |
| 9 | Independent kill switch | `SERPAPI_KILL=on`: the client refuses before the store, the key or the guard. The guard's own `SERPAPI_QUOTA_KILL=on` also remains. Neither touches Ignav | `serpapi-discovery` (gates) |
| 10 | Regression with calendar, cached and SerpApi data together | `runV2` with all three sources: calendar legs uncalibrated, cached legs at 1.89, SerpApi legs at the provisional prior. A run without SerpApi is identical to before (no wait, no prior, no `serpapi` block) | `serpapi-v2-integration` (6 tests) |

**Item 5, calibration:**
- SerpApi rows are planned with a **provisional** prior: `serpapi-explore` and `serpapi-deals` at ratio 1.3 with spread 0.4 (`flight-calibration.withProvisional`).
- The prior applies only when the fare book holds SerpApi rows.
- A source listed in `PLANNER_V2_FLIGHT_CALIBRATION`, or calibrated by a fitted model, wins over the prior.
- The ratios are **hypotheses, not measurements**:
  - the half round trip is probably below the live one-way price;
  - the wide spread keeps the planner's confidence low until the team searches measure it.
- Cached fares keep 1.89; calendar prices stay uncalibrated.

**Item 8, fare book:**
- SerpApi rows enter the same V2 fare book as cached and calendar fares.
- Each one is **half a Google round-trip price** (`estimateKind: 'split-round-trip'`). It is an estimated hint, not an observed fare in that direction.
- New precedence for the same leg and date, best first:
  1. fresh calendar cell
  2. cached exact-date fare
  3. stale calendar cell
  4. SerpApi row
  5. cached month-cheapest moved to another date
- Before this change SerpApi ranked second.

## 2. Planning deadline for Explore (investigation)
**The problem:**
- Today V2 waits for discovery rows for at most half of `PLANNER_V2_DEADLINE_MS`: 2 s at 4,000 ms.
- Explore measured 2.6–6.5 s per request, so most responses would miss that wait.
- The readiness note proposed `PLANNER_V2_DEADLINE_MS=7000`. That change has drawbacks:
  - it lengthens the load and planning windows of **every** team V2 search, with or without SerpApi;
  - SerpApi and calendar rows were merged into one promise, so calendar rows would also wait for SerpApi.

**Implemented instead:**
- **Separate rows.** `generated-tour` passes V2 `plannerV2Rows: { calendar, serpapi }`.
  - Calendar rows are read as before.
  - The current engine still gets the merged rows, unchanged.
- **Its own wait.** SerpApi rows are awaited until `PLANNER_V2_SERPAPI_WAIT_MS`.
  - The default is 5,000 ms from the start of V2 (range 0–8,000).
  - The wait starts only after Toronto's partitions are read, so that time overlaps the request.
- **Only the time waited is added.** It extends the load window and the planning deadline, so planning keeps its full budget.
  - A search without SerpApi waits 0 ms and is unchanged.
  - A search with SerpApi is slower by at most the wait.
- **Leave `PLANNER_V2_DEADLINE_MS` at 4,000.**

**Expected latency:**
- Discovery starts when the search starts. V2 reaches the wait after reading the origin partitions, so the added time is about the Explore time minus that read.
- The worst case is 5 s plus at most 0.2 s. That holds because the discovery deadline (`SERPAPI_DISCOVERY_DEADLINE_MS`, 5 s) ends the request within the same window.
- **Not yet measured live.** In the activation test, read `timings.serpapiWaitedMs` and `serpapi.arrived` per search.
- **Acceptance:**
  - median wait ≤ 3 s;
  - no more than one search in three with `arrived: false`;
  - total latency within V47's median (25.6 s) plus 3 s.
- If acceptance fails, lower `PLANNER_V2_SERPAPI_WAIT_MS`; no deploy is needed.

## 3. Out of scope and unchanged
- Price Index:
  - restriction unchanged and still unresolved;
  - not used for SerpApi;
  - no expansion of restricted use.
- Nuitée live integration unchanged.
- Calendar collection stays off.
- No Stage 2 and no ML.
- No storage of SerpApi prices beyond one search.
- SerpApi prices are never shown to customers. Every shown trip is still priced live by Ignav and Nuitée.
- Discovery optimisation and city intelligence belong to Codex (GV-V2-DISCOVERY-002).

## 4. Permission (record before activation)
**What the owner reports:**
- SerpApi has granted permission.
- The written grant is not in the repository.
- The earlier research recorded every use as unconfirmed, on branch `gv-provider-serpapi` (`docs/GV-PROVIDER-SERPAPI.md`, not merged to `main`).
- That research is summarised in the readiness note, section 1. Its full text stays on that branch: it also covers other suppliers' terms, which are outside this change.

**The written scope must cover, at least:**

| Use | Needed for activation |
|---|---|
| Using Explore and Deals prices per search to choose which trips to verify (planning) | **Yes** |
| Holding a response in memory within one search, including request coalescing and SerpApi's one-hour cache | **Yes** |
| Counting requests and sources per search in our logs and analytics, with no prices stored | **Yes** |
| Storing prices beyond a search | No (not requested) |
| Showing a SerpApi price or Google's discount to customers | No (not requested) |
| ML or training | No (not requested) |

**Action:** record the text or a reference (date, sender, plan) in this section. Activation step 4 waits for it.

**Permission record** (filled in by the owner; as of 4 December 2026 the grant has been reported but not supplied):

| Field | Value |
|---|---|
| Date of the grant | — |
| From (SerpApi contact or support ticket reference) | — |
| SerpApi plan and monthly searches | — |
| Covers planning use per search (row 1) | — |
| Covers in-search holding and SerpApi's one-hour cache (row 2) | — |
| Covers request counts in logs and analytics without prices (row 3) | — |
| Where the original is kept (not in Git if it contains account details) | — |

## 5. Activation procedure (each step approved by the owner; SerpApi requests only from step 5)

| Step | Change | Check |
|---|---|---|
| 1 | Guard settings: `SERPAPI_QUOTA_ENABLED=on`, `APPROVED=true`, `ACCOUNT=globevoy-serpapi-production`, `PERIOD=monthly`, `PERIOD_START` (plan renewal, UTC), `DAILY=20`, `HOURLY=10`, `BILLING` as the plan allows, `EXPLORE_UNITS=1`, `DEALS_UNITS=1`, `WARN_PERCENT=50,80,95`, `SERPAPI_CONTROL_TABLE` (the Ignav control table). Then write the stop row `SERPAPISTOP#globevoy-serpapi-production` with the fingerprint | `hybrid-readiness.cjs readiness` shows the guard as configured |
| 2 | IAM: attach `ops/serpapi/quota-policy-template.yml` and `ops/serpapi/secret-policy-template.yml` to the Lambda role | Policy simulator or a dry read |
| 3 | The owner creates the secret (for example `globevoy/serpapi`) in the console and sets `SERPAPI_SECRET_ID`. No `SERPAPI_API_KEY` | Readiness check: key from Secrets Manager |
| 4 | `SERPAPI_EXPLORE=on`. Leave Deals off. Leave `SERPAPI_DISCOVERY` unset. Leave `PLANNER_V2_DEADLINE_MS=4000`. Needs the written scope from section 4 | Readiness check |
| 5 | 2–3 team searches (Toronto; same budgets as the V45 and V46 validations), at least 2 minutes apart | `validation-report.cjs`: `calendar.serpapi`, `serpapiWait`, `legSources`, live/plan by source; `diagnostics.serpapiDiscovery` |

**Test budget:**
- At most 3 Explore requests per search, through the per-search cap of US$0.05.
- At most 9 requests in total, about US$0.15 at the guard's estimate of US$0.015 per request.
- Inside the daily cap (20) and hourly cap (10).
- Ignav use is unchanged by SerpApi: SerpApi adds candidates, not checks.

## 6. Rollback
**Immediate, with no deploy (any one of these):**
- `SERPAPI_KILL=on`: the client refuses at once.
- `SERPAPI_QUOTA_KILL=on`: the guard refuses at once.
- Remove `SERPAPI_EXPLORE`.
- Disable the stop row.

None of these affects Ignav, Nuitée or the calendar.

**Code:** publish the previous Lambda version (V47 = version 47). This PR's code is inert while SerpApi is off:
- the client refuses before any request;
- V2 without SerpApi rows behaves exactly as V46 (test).

## 7. Checks
- `npm run test:repo`: pass.
- `npm test`: see the PR description.
- Targeted suites:

| Suite | Tests |
|---|---|
| `serpapi-v2-integration` (new) | 7 |
| `serpapi-discovery` | 15 |
| `provider-spend-guard` | 13 |
| `planner-v2-integration` | 7 |
| `planner-v2-hands-on-fixes-2` | 14 |
| `planner-v2-validation-report` | 1 |
| `hybrid-benchmark` | — |

`hybrid-benchmark` now simulates an approved team activation: team marker, injected key, and the real guard over an offline store.

**Updated tests (behaviour changed by design, assertions not weakened):**
- `serpapi-discovery`:
  - requests need the team marker, an injected key and a configured guard;
  - a configured key is refused;
  - the no-key case uses an empty secret.
- `provider-spend-guard`:
  - a disabled SerpApi guard now refuses;
  - `SERP_ENV` gains an hourly limit, now required;
  - Ignav assertions are unchanged.
