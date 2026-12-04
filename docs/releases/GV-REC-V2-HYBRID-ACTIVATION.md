# GV-REC-V2 hybrid test: controlled activation of Ignav calendars and SerpApi (plan)

**Status:** prepared, not activated. Storage, permissions and the collection plan in detail: `GV-IGNAV-CALENDAR-ACTIVATION.md` and `ops/ignav/calendar-storage-template.yml`. No bucket, setting, schedule or key has been created or changed, and no paid request has been sent. Each step below needs the owner's approval. SerpApi also needs SerpApi's written permission for planning use, which has not been given.

**Goal:** test the complete hybrid V2 for the owner's account only:
- cached Travelpayouts fares (calibrated 1.89×);
- Ignav calendar cells (per-date prices, not marked up);
- SerpApi Explore/Deals rows (fresh per search).

Every price is still checked live with Ignav and Nuitée before it is shown.

## Guarantees during the test
- **Owner's account only.** `PLANNER_V2_TEAM_HYBRID=on` turns the inputs on only for a verified team V2 search. `SERPAPI_DISCOVERY` and `IGNAV_CALENDAR_READ` stay off globally, so customers' searches do not change.
- **Ignav limits unchanged.** The owner's US$10 Ignav dashboard limit stays the outer bound, and the ledger caps are unchanged.
  - Calendar requests are reserved as purpose `calendar` under `IGNAV_QUOTA_PURPOSE_CAPS=calendar:<n>`, so they cannot use the live checks' allowance.
  - `IGNAV_CALENDAR_ON_DEMAND` stays off, so a search never buys calendar data.
- **SerpApi limits.** At most US$0.05 per search (`SERPAPI_MAX_USD_PER_SEARCH`, 3 requests at about US$0.015). The spending guard (`SERPAPI_QUOTA_*`, stop row) and a monthly cap are set before the key.
- **Budget rules unchanged.** The protected budget, the live checks and the "never silently exceed the budget" rule are untouched. Calendar and SerpApi rows stay `ESTIMATED` until checked live.
- **Rollback.** Remove `PLANNER_V2_TEAM_HYBRID` (inputs off at once). V42 and V43 remain published versions.

## Steps
### 0. Deploy V44 (this branch)
- **What:** merge, publish V44 and point the alias at it.
- **Suggested settings:** `PLANNER_V2_LIVE_DEADLINE_MS=22000`, `PLANNER_V2_HOTEL_PREFETCH=on`.
- **Then:** 2–3 team searches without the hybrid inputs. Read `planner-v2-live`: `verified`, `displayed`, `v2Slots`, `deadlineMs`, and Nuitée latency.
- **Cost:** live checks only, as today.

### 1. Calendar storage (infrastructure)
- Create a bucket, or use a prefix in an existing GlobeVoy bucket.
- Grant the `globevoy-recommendations` role `s3:GetObject` and `s3:PutObject` on that prefix only.
- Set `IGNAV_CALENDAR_BUCKET` and `IGNAV_CALENDAR_PREFIX`.
- With collection still off, nothing is read until step 4.
- **Cost:** none.

### 2. Calendar purpose cap
- Set `IGNAV_QUOTA_PURPOSE_CAPS=calendar:100` for the first test.
- **Cost:** none.

### 3. First calendar collection (paid, small)
- **Plan offline first** (sends nothing):
  ```
  node ops/planner-v2/hybrid-readiness.cjs calendar-plan --origin YYZ --destinations LIS,MAD,AGP,FLL,YWG,CMN,CAI --intercity LIS-MAD,MAD-AGP,AGP-LIS,CMN-AGP --months 2 --max-requests 20
  ```
- **Then, with approval:**
  - set `IGNAV_CALENDAR_COLLECT=on` and `IGNAV_CALENDAR_APPROVED=true`;
  - invoke the Lambda with `{"globevoyJob":"ignav-calendar","origin":"YYZ","storeOrigin":"YTO","destinations":[...],"intercity":[...],"months":2,"maxRequests":20}`, first with `"dryRun":true`, then without;
  - remove `IGNAV_CALENDAR_COLLECT` again afterwards.
- **Why `storeOrigin` YTO:** the site sends "Toronto", which the search resolves to YTO.
- **Cost:** about US$0.04 (20 pair-months at about US$0.002). Check the stored cell count and the Ignav usage log.
- **No schedule yet:** the EventBridge template stays DISABLED.

### 4. Calendar in V2 (owner's account)
- Set `PLANNER_V2_TEAM_HYBRID=on`. With no SerpApi key, only the calendar is added.
- Run 2–3 team searches. Read:
  - the `planner-v2` line: `fareBook.calendar` (cells used), `shapes` (do multi-city trips now fit?), `planned`;
  - `planner-v2-live`: `verified` and `displayed`.
- **Cost:** live checks only.

### 5. SerpApi (only after SerpApi's written permission)
- **Settings:**
  - the spending guard: `SERPAPI_QUOTA_ENABLED`, `SERPAPI_QUOTA_*`, `SERPAPI_CONTROL_TABLE`, the stop row, and `ops/serpapi/quota-policy-template.yml` attached to the role;
  - the key in the Lambda configuration (entered by the owner);
  - `SERPAPI_EXPLORE=on` (and optionally `SERPAPI_DEALS=on`);
  - `PLANNER_V2_DEADLINE_MS=7000`, so V2 waits for discovery rows (discovery deadline 5 s; V2 is team-only, so this affects only team searches).
- **Then:** 2–3 team searches. Read `fareBook.serpapi` and `diagnostics.serpapiDiscovery`.
- **Cost:** at most US$0.05 per search.

### 6. Readiness check at any point (prints no secret values)
```
aws lambda get-function-configuration --function-name globevoy-recommendations --region us-east-2 --query Environment.Variables --output json | node ops/planner-v2/hybrid-readiness.cjs readiness
```

## Known limits
- **Calendar job:** destinations must be listed in the event (the fare-map shortlist is not wired to the job).
- **Calendar data shape:** cells carry no stops or duration (Ignav's cheapest-dates contract). Each cell uses the `max_stops` 1 filter as an upper bound.
- **Calendar rows and the current engine:** stored under YTO, calendar rows from YYZ are keyed by YYZ, so the current engine's outbound reads (keyed YTO) do not use them. V2 reads all rows and maps YYZ to YTO. This only matters if calendar reading is ever turned on globally.
- **What the test can show:** a few searches show whether the hybrid inputs change what V2 proposes and what passes. They are not a benchmark, and the results are never described as globally optimal.
