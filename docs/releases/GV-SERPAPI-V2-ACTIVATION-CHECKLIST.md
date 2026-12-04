# GV-SERPAPI-V2: activation checklist (owner approval required at every step)

**Status:** prepared on 4 December 2026, brought up to date with V47 (FIX-4) the same day. **No activation step has been done.**
- SerpApi stays disabled until the owner approves each step.
- Code: PR #248, merged with main at V47 (`c9bdf18`: FIX-4 and the V46 roadmap); `npm test` passes (110 commands). The one conflict, in `planner-v2/v2-optimizer.js`, keeps both SerpApi and FIX-4. Design: `GV-SERPAPI-V2-INTEGRATION.md`.
- SerpApi is requested only at step 6.

**Proposed pilot (for separate owner approval):** at most **9 SerpApi requests, about US$0.15** at the guard's estimate: 3 team searches × at most 3 requests each (the per-search cap). Details in step 6.

**Prerequisites:**
- [ ] PR #248 is merged and deployed as its own Lambda version, after review.
  - The previous version (V47, Lambda version 47) stays published for rollback.
  - With SerpApi off, the deployed behaviour is the same as V47 (tests).
- [x] The calendar origin-key fix (PR #251) is deployed: V46, Lambda version 46, 4 December 2026.
- [x] FIX-4 (PR #256, V2 stay lengths and the final itinerary guard) is deployed: V47, Lambda version 47, 4 December 2026, and passed its controlled validation (a multi-city trip was shown).
  - Team searches now load 2,610 calendar cells, so a SerpApi test measures SerpApi on top of the calendar, not instead of it.
- [ ] The written permission scope is recorded in `GV-SERPAPI-V2-INTEGRATION.md`, section 4, covering:
  - planning per search;
  - holding responses in memory within one search;
  - counting requests in logs.

## 1. Quota configuration (Lambda settings; no SerpApi request)

| Setting | Value for the team test | Why |
|---|---|---|
| `SERPAPI_QUOTA_ENABLED` | `on` | Without it, every request is refused (`serpapi-quota-not-enabled`) |
| `SERPAPI_QUOTA_APPROVED` | `true` | Required by the guard |
| `SERPAPI_CONTROL_TABLE` | the Ignav control table (`globevoy-ignav-control` stack) | Ledger rows are prefixed `SERPAPI#` and `SERPAPISTOP#`; they never touch Ignav rows |
| `SERPAPI_QUOTA_ACCOUNT` | `globevoy-serpapi-production` | Ledger account |
| `SERPAPI_QUOTA_PERIOD` | `monthly` | Required for SerpApi |
| `SERPAPI_QUOTA_PERIOD_START` | the plan's renewal time, UTC, e.g. `2026-12-01T00:00:00Z` | Billing window |
| `SERPAPI_QUOTA_DAILY` | `20` | Daily cap |
| `SERPAPI_QUOTA_HOURLY` | `10` | Required for SerpApi |
| `SERPAPI_QUOTA_BILLING` | the plan's monthly searches, at most what is paid for (e.g. `250` on the free plan) | Monthly cap |
| `SERPAPI_QUOTA_EXPLORE_UNITS`, `SERPAPI_QUOTA_DEALS_UNITS` | `1`, `1` | One unit per SerpApi search |
| `SERPAPI_QUOTA_WARN_PERCENT` | `50,80,95` | Usage warnings |
| `SERPAPI_QUOTA_PURPOSE_CAPS` | optional, e.g. `discovery:200` | Leave room for later purposes |
| `SERPAPI_MAX_USD_PER_SEARCH` | unset (default US$0.05, about 3 requests) | Per-search cap |

- [ ] **Check:** run the helper below (offline; prints no secret values). Expect `ok: true` and note the fingerprint.

  ```
  aws lambda get-function-configuration --function-name globevoy-recommendations --region us-east-2 --query Environment.Variables --output json | node ops/serpapi/guard-fingerprint.cjs
  ```

## 2. Stop row (closed first)
- [ ] Write the helper's `stopRowClosed` item (`SERPAPISTOP#<account>`, `sk` `control`, `configuration` = fingerprint, `enabled` false) with an operator role. The runtime role cannot write it.
- [ ] Confirm that one team search with the stop row closed logs SerpApi refusals and makes no SerpApi request.
  - This needs steps 3–5 in place.
  - It costs no SerpApi request.
  - It does cost one Ignav-verified search, so run it as the first test search.

## 3. IAM
- [ ] Attach `ops/serpapi/quota-policy-template.yml`: ledger rows of this account only.
- [ ] Attach `ops/serpapi/secret-policy-template.yml`: `GetSecretValue` on one secret ARN.
- [ ] Check with the IAM policy simulator:
  - allowed on that secret and on the `SERPAPI#` and `SERPAPISTOP#` rows;
  - denied on `IGNAV#` rows and on other secrets.

## 4. Secret
- [ ] The owner creates the secret in the Secrets Manager console (for example `globevoy/serpapi`, plain key or JSON `{"apiKey": ...}`) and sets `SERPAPI_SECRET_ID`.
  - The key never goes into chat, Git or Lambda settings.
- [ ] **Security checks**, all expected by the helper and `ops/planner-v2/hybrid-readiness.cjs readiness`:
  - `SERPAPI_API_KEY` absent; the client refuses a configured key;
  - `SERPAPI_TEAM_SEARCH` absent; it is set per team search only, and a configured value is cleared for public searches;
  - `SERPAPI_DISCOVERY` unset globally;
  - `SERPAPI_KILL` and `SERPAPI_QUOTA_KILL` off;
  - `PLANNER_V2_TEAM_MODE=on`, `PLANNER_V2_TEAM_HYBRID=on`, team hashes set, `PLANNER_V2` not on for everyone.

## 5. Enable Explore
- [ ] Set `SERPAPI_EXPLORE=on`. Leave Deals off.
- [ ] Keep `PLANNER_V2_DEADLINE_MS=4000`. `PLANNER_V2_SERPAPI_WAIT_MS` stays at its default of 5000.
- [ ] Open the stop row: `enabled` true, with the same fingerprint.

## 6. Test (the only SerpApi spend)

Run as its own experiment, after the V48 flight-quality and date-pass phases, with their settings unchanged: see `GV-SERPAPI-V2-PILOT-EXPERIMENT.md` for the baseline and what is measured.

| | Limit |
|---|---|
| Searches | 3 team searches, Toronto, one adult, flexible dates (C$1,500, C$2,500, C$3,000), at least 2 minutes apart, with the team opt-in (`?gvteam=v2`) |
| SerpApi requests | at most 3 per search (per-search cap), **at most 9 in total, about US$0.15** at the guard's estimate |
| Ignav | as in the V45 and V46 validations: at most 40 requests for the three |

**Read with:**
- `ops/planner-v2/validation-report.cjs`, which reports `calendar.serpapi`, `serpapiWait` and `legSources`;
- the SerpApi usage events;
- `diagnostics.serpapiDiscovery`.

**Pass:**
- SerpApi rows reach the fare book (`fareBook.serpapi > 0`) in at least 2 of 3 searches.
- Median `serpapiWaitedMs` ≤ 3 s, and total latency ≤ V47 median (25.6 s) + 3 s.
- No budget violation; live verification unchanged.
- Guard counters equal the SerpApi requests sent.
- No refusal reasons other than the per-search cap.

**Measure:**
- Compare live and planned prices on legs planned from SerpApi rows against the provisional 1.3.
- Record the measured ratio. Change it only with more data.

## 7. Rollback (any one; no deploy; independent of Ignav, Nuitée and the calendar)
1. `SERPAPI_KILL=on`: the client refuses at once.
2. `SERPAPI_QUOTA_KILL=on`: the guard refuses at once.
3. Stop row `enabled` false.
4. Remove `SERPAPI_EXPLORE`.

**Code:** publish the previous Lambda version.

**Ledger rows:** keep them for the billing window.
