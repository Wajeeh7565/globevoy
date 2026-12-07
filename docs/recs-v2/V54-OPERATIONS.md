# GV-V54 — controlled release, API intelligence and production reliability

**Status, 7 December 2026:** preparation complete, nothing merged, deployed, enabled or paid for.
- No setting or secret was changed, and no provider request was made.
- Every owner-gated step is in section 10, with its exact command, maximum charge, expected benefit and rollback.

| Task | Result |
|---|---|
| A. Baseline | `integration/v53-rc` at `b53bdec`: the V53 RC plus #292's docs-only head. Code is identical to the tested `51666c7`. Package, configuration, runtime, IAM and rollback all verified. Ready to deploy. |
| B. Calendar | 12 events, at most 142 Ignav requests (US$0.284), including a 1-request validation event. Quota, pricing, permissions and flags checked. Needs step 1 deployed first. |
| C. AeroDataBox | Free plan is non-commercial, so the pilot needs a paid plan: smallest is US$7.50 for one month. Pilot sized at 784 units. Default-off `SCHEDULE_PRESCREEN` module built (branch `feat/v54-schedule-intelligence`). |
| D. SerpApi | No key configured. Written data-use permission is still missing. A 24-search comparison pilot is defined; integration stays off. |
| E. Nuitée | Experiment redesigned around a new default-off V1 cohort (branch `feat/v54-nuitee-v1-cohort`). At most 1,440 Ignav requests (US$2.88). |
| F. Hotel costs | Production does not log live hotel prices. Bounds from 150 checks show only 4 of 18 hotel budget failures prove an underestimate. Exact matching needs `GV_ANALYTICS_VERIFICATION_STAY_COSTS=on` (free, owner decision). |
| G. Evidence | `gv-v54-priced-evidence.json` (12,349 rows; 279 of 293 markets fresh both ways today) and its schema are in the shared notes, outside Git. |
| H. Gemini | 101 corrections revalidated and rebuilt without reformatting the registry (branch `data/v54-factual-corrections`). Eligibility unchanged. |
| I. Acceptance | 28 matched guest-first searches per arm at C$1,000–5,000. At most US$1.12 per arm. |

## 1. Baseline release (Task A)

**Source.** `integration/v53-rc` at `b53bdec`:
- `main` `9bfbec8`;
- #284 (`2a2eb63`), #289 (`4328f6d`), #288 (`2d81903`), #291 (`8f2f862`, with the outcome classifier fix);
- #292 (`02de135`).

Every PR head as of 7 December is an ancestor. #292's last commit adds only `docs/recs-v2/V53-OPERATIONS.md`, so it was merged into the RC. #285–#287 are superseded and not merged on their own. #290 (`74a03a6`) stays out: its selection changes run only from offline scripts.

**Tests.** On `51666c7`:
- `npm test` 131/131;
- `test:repo` PASS;
- release group 7/7;
- disabled-mode equivalence identical to `main`.

`b53bdec` adds only the docs file.

**Package.** `.cache/v54-base-b53bdec.zip` in `globevoy-v53int` (9.3 MB). Lambda SHA-256 (base64): `oMNgUZA29tJBosxOJaSWDZcnkH65cXvtY5USjPZVq4Q=`. It is file-for-file identical to `v53-rc-51666c7.zip` except `launch-manifest.json` (source commit and build time).

**Production, read on 7 December:**
- `globevoy-recommendations`: `nodejs24.x`, x86_64, handler `src/lambda.handler`, 1,769 MB, 90 s, state Active.
- The function URL serves `$LATEST` = version 50 (`9bfbec8`, `QRMPf01P359l5g0UTitqeIeR8IvwQrQAo812Jx7DMp0=`).
- Configuration: 68 settings, hash `859fa196a9bfa28ef48847a0`, unchanged since V53.
- These settings are unset and stay unset at deployment:
  - `NUITEE_EARLY_STAYS`, `NUITEE_STAY_GRACE_MS`, `NUITEE_RELIABILITY_SCOPE`;
  - `PLANNER_V2_BALANCED_ARCHIVE_*`;
  - `IGNAV_CALENDAR_COLLECT`, `IGNAV_CALENDAR_APPROVED`;
  - `GV_ANALYTICS_EXACT_VERIFICATION_INPUTS`, `GV_ANALYTICS_VERIFICATION_STAY_COSTS`.
- Global `PLANNER_V2` is unset (off). Team mode is unchanged.

**IAM.** The function role already grants what the release uses:
- the fare-map table;
- the Ignav quota control table (`GetItem`, `UpdateItem`, `ConditionCheckItem`);
- the calendar bucket (`Get` and `Put` on `fare-calendar/*`, which covers the new lock and run-record keys, plus `ListBucket`);
- the Nuitée, Jinko and Stay22 secrets;
- analytics.

No IAM change is needed.

**Rollback artifact.** `globevoy-v51int/.cache/v51-9bfbec8.zip` hashes to version 50's CodeSha256. Version 50 also stays published.

## 2. Calendar collection (Task B)

**Verified on 7 December:**

| Check | Result |
|---|---|
| Ignav price | US$2.00 per 1,000 requests (first 100,000 a month). One cheapest-dates request covers up to 31 dates. Only successful responses are billed. No rate limits. Source: ignav.com/pricing. |
| Monthly quota (`IGNAV_QUOTA_BILLING`) | 4,750; 1,745 used since 1 December; **3,005 left** |
| Calendar purpose cap | 1,090; 462 used; **628 left** |
| Daily cap | 670; 0 used today (9 on 6 December) |
| Kill switch | `IGNAVSTOP` control row present, collection enabled |
| Safety code (#288: lease, run records, resume, deferral) | In the RC, **not yet deployed**. After step 1, check CodeSha256 and run the free dry-run below |
| Lock and run-record permissions | Covered by `CalendarAccessPolicy` (`fare-calendar/*`) |
| Approval flags | `IGNAV_CALENDAR_COLLECT` and `IGNAV_CALENDAR_APPROVED` unset (collection refused) |
| AWS CLI retries | The runner sets `AWS_MAX_ATTEMPTS=1` and a 120 s read timeout; it never re-invokes |

**Events** (shared notes, `gv-v54-calendar-events/`):

| Event | Jobs | Purpose |
|---|---|---|
| `v54-cal-000-validate` | 1 | LIS→OPO, January. Validates persistence; a second run must send 0 (resume) |
| `v53-cal-001` | 14 | LIS→OPO January–March (January skipped once fresh) and the other targeted gaps |
| `v53-cal-002`…`008` | 97 | Missing intercity directions, other targeted gaps and high-value missing dated evidence |
| `v54-cal-009`…`011` | 30 | The 14 markets that lost a direction since V53 (January and February) |

The 14 markets, by missing direction:
- outbound: BOD, LGK, NUE, KIX, SPU, DYG, LCA, GND, AKX and TNR;
- return: CTS, PRN and BOJ;
- both: SID.

**Ceiling.**
- 142 requests at most, US$0.284. The validation request is one of them; event 001 then skips that month, so 141 requests are expected at most.
- The runner stops at the first refusal, error, ok:false, stopped run, less than 80% success, or 0 cells.
- If an invocation dies after a provider answer but before saving, at most 4 pair-months of that round are lost. They are not retried automatically.
- A manual rerun of the same `runId` skips finished jobs. At worst it re-buys those 4 requests (US$0.008).

**Report after the run:** charges (the Ignav dashboard and the quota ledger's `purpose#calendar` row), saved cells, failures, coverage gained (re-run the evidence export) and the new expiry dates (observedAt + 7 days).

## 3. AeroDataBox schedule pilot (Task C)

**Terms** (aerodatabox.com pricing, terms and FAQ, and the OpenAPI document; read 7 December):

| Question | Finding |
|---|---|
| Plans | API.Market: Basic free (400 units, 7-day trial), Pro US$7.50/month (5,000 units), Pro 2 US$15 (15,000), Ultra US$37.50 (50,000). RapidAPI: Basic free (400), Pro US$8, Ultra US$40, Mega US$200. Direct: Starter US$19 (40,000), Growth US$99, Scale US$499 |
| Units | Tier 1 = 1 unit, Tier 2 = 2, Tier 3 = 6. Airport FIDS `/flights/airports/{codeType}/{code}/{from}/{to}` is Tier 2. Daily route statistics `/airports/{codeType}/{code}/stats/routes/daily` is Tier 3 |
| Commercial use | **Free/Basic: not allowed** (attribution required). Paid plans: allowed (terms 5.3) |
| Caching and retention | Standard plans (Basic, Pro, Ultra, Starter): raw data 7 days. Extended (Growth, Ultra 2): any duration while subscribed |
| Derived intelligence | Our own aggregates computed from many retrievals carry no caching limit (terms 5.6, FAQ). Redistributing raw data is prohibited. Sublicensing derived data commercially needs a B2B plan. No resale on any plan |
| Window and range | FIDS window at most 12 h on Basic, Pro, Ultra and Starter (24 h on higher plans). History 365 days; future schedules up to 365 days, "subject to data coverage"; live data only about a day ahead |
| Fields | Flight number, airline, `codeshareStatus` (Unknown, IsOperator, IsCodeshared), scheduled UTC and local times, aircraft. No separate operating-carrier field |
| Pagination | Not stated |
| Completeness | Delays, omissions and errors are possible. Not for operational use. No SLA. Coverage varies by airport and region |

**Key:**
- No AeroDataBox or SerpApi variable exists in the production configuration. Only names were read.
- The collector reads `ADB_API_KEY` from the operator's environment.
- The owner's V49 YYZ sample was retrieved manually under the owner's own account.

**Smallest plan for approval:** API.Market **Pro, US$7.50 for one month**. It allows commercial use and gives 5,000 units, against 784 needed. Cancel after the pilot.
- Raw captures must be purged within 7 days: run the collector with `--retain-days 7`, then `--purge`.
- The derived route statistics may be kept.
- RapidAPI Pro (US$8) is equivalent if the owner already has a RapidAPI account (key header `X-RapidAPI-Key`).

**Pilot** (dry-run plan checked with `ops/schedules/collect-schedules.cjs`):
- **Airports (14):** YYZ, LIS, OPO, MAD, BCN, AGP, PRG, RMO, WAW, VNO, CMN, RAK, HKT and DPS. These are Toronto, the requested Iberian gateways, and every airport in V53's 26 travel-burden failures:
  - YYZ–PRG–LIS–RMO (Prague, Lisbon, Chișinău);
  - YYZ–HKT–DPS (Phuket, Bali);
  - Lisbon with Málaga, Casablanca, Marrakesh, Warsaw and Vilnius.
- **Weeks:** two full local weeks, 11–17 January and 8–14 March 2027. Each gives a 7-day frequency, and together they show a winter and a spring week.
- **Size:** 2 × 196 windows of 12 h = 392 requests = 784 units (US$1.18 of the plan's value).

**Tests to run on the derived statistics** (`--derive`):

| Question | How it is read |
|---|---|
| Impractical onward journeys | Prague–Chișinău, Phuket–Bali and Lisbon–Vilnius: frequency class, departure and arrival local times |
| Poor arrival or departure timing | All arrivals after 23:00, or all departures before 06:00 |
| Excessive travel burden and lost vacation time | Block times and arrival-day offsets, compared with V53's guard inputs for the same legs |
| Frequency | Daily, frequent (4–6 days), infrequent (1–3) or no direct service, all from a fully covered week |
| Gateway-to-secondary opportunities | Direct onward service from LIS, MAD, BCN and PRG |

**Limits:** schedules are not tickets, seats or protected connections. No direct service in the covered windows is reported as "unknown, a connection may exist". Frequency is never inferred from one day.

**Integration built** (branch `feat/v54-schedule-intelligence`, commit `fff19cc`):
- `backend/services/domain/schedules/schedule-intelligence.js`:
  - derives route statistics with provenance (provider, collected range, observedAt, derivedAt) and an expiry (90 days by default);
  - classifies frequency only from 7 consecutive fully covered days;
  - `screenLeg` / `screenItinerary` return practical, caution, impractical or unknown. "Impractical" is only possible on short trips.
- `SCHEDULE_PRESCREEN`: off (default), shadow or on. Nothing calls it yet; the call site in the V1/V2 pipelines is Codex's.
- `collect-schedules.cjs --derive` writes `route-stats.json` under `.cache/`, with no flight-level rows.
- Tests: 5 new, registered.

## 4. SerpApi (Task D)

**Existing integration:** Explore and Deals discovery (`SERPAPI_EXPLORE`, `SERPAPI_DEALS`, `SERPAPI_DISCOVERY`, all off).
- It has a spending guard, coalescing and a circuit breaker.
- Responses are not stored.
- It does not call the Google Flights engine, which is the one that carries durations and layovers.

**Terms** (serpapi.com pricing, legal, Google Flights API and Account API; read 7 December):

| Item | Finding |
|---|---|
| Plans | Free 250 searches/month (50 an hour). Starter US$25 for 1,000. Developer US$75 for 5,000. Production US$150 for 15,000 (the first plan with the Legal Shield) |
| Commercial use | Not stated for Free. The terms bar reselling or exploiting the service without written permission. The Legal Shield covers collection, not how the data is used |
| Counting | Cached (identical request within 1 hour), errored and failed searches are free. The Account API is free. Return flights need a second `departure_token` request, probably counted |
| Retention | SerpApi keeps search data 31 days. No stated limit on what we store, beyond the resale bar |
| Google Flights fields | Per-segment `duration`, `total_duration`, `layovers[]` (with overnight), departure and arrival airport times, `airline`, `flight_number`, `price`, `price_insights`. One-way `type=2`, multi-city `type=3` |

**Account and quota:** no `SERPAPI_API_KEY` in production, and none in this machine's environment. The owner can check quota for free with the Account API under their own key.

**Recommendation:** keep SerpApi out of live verification. It would be a second paid live system with weaker terms than Ignav.

**Minimal pilot,** only after SerpApi's written permission for planning use (still outstanding since `GV-SERPAPI-DISCOVERY`):
- 24 one-way Google Flights searches, inside the free 250;
- they replay 12 V53 legs where Ignav was checked (6 travel-burden failures, 6 shown trips), each on two dates;
- compare duration, stops, layovers, times and price with the logged Ignav outcome;
- offline, with no customer exposure.

This needs a small `google_flights` adapter, which is not built: building it before permission would be wasted work.

## 5. Nuitée experiment, corrected (Task E)

**Why the V53 design was wrong.** Team searches already prefetch every candidate's hotels (`PLANNER_V2_HOTEL_PREFETCH=on`), so early stays change nothing there. Guests never receive the controls.

**New control** (branch `feat/v54-nuitee-v1-cohort`, commit `37e2b58`, `npm test` 132/132):
- `NUITEE_V1_COHORT_SUBS` lists hashed accounts that stay on V1 but receive `NUITEE_EARLY_STAYS` and `NUITEE_STAY_GRACE_MS`. It is set like `PLANNER_V2_TEAM_SUBS`, by the owner, and is empty by default.
- The analytics record gains, only when set: `cohort: "nuitee-v1"`, `staysGraceMs` / `graceUsedMs`, and `earlyStays` / `earlyStaysUsed`.
- Guests, customers and team accounts are unchanged.
- The cohort uses V1 member pages. The guest path (one trip per page) cannot be isolated without exposing public users, so guest impact is inferred from the same engine.

**Arms.** The same 6 queries run in each arm, in 2 interleaved blocks (A B C D E F, then F E D C B A), 12 searches an arm:
- C$1,500, C$2,500 and C$4,000;
- single city and two cities;
- 1 adult, flexible dates.

| Arm | Account | Settings |
|---|---|---|
| A. V1 sequential (control) | cohort | none |
| B. V1 early stays | cohort | `NUITEE_EARLY_STAYS=on` |
| C. V1 grace | cohort | `NUITEE_STAY_GRACE_MS=3000` |
| D. V1 early + grace | cohort | both |
| E. V2 prefetch (existing) | team | none |
| F. V2 prefetch + grace | team | `NUITEE_STAY_GRACE_MS=3000` |

**Measured per search:**
- displayed verified trips (primary);
- hotel outcomes (ok, timeout, provider error, unavailable, over budget, rejected, other stage), from the corrected classifier;
- repeated hotel sends after live flights move a check-in (the V53 waste: 9 of 22);
- grace used, and whether it turned into a shown trip;
- p50 and p90 latency;
- Ignav sends per shown trip.

**Decision rule:**
- **Adopt a treatment** only if displayed verified trips per search rise by at least 10% against its control, with p90 latency up by no more than 2 s and Ignav sends per shown trip not higher.
- **A longer deadline is justified** only if grace converts into at least 1 extra shown trip per 10 searches.
- **The 98% figure** remains a model until this run.

**Cost:**
- at most 72 searches × 20 Ignav sends = 1,440 requests (US$2.88);
- about 480 expected (US$0.96);
- Nuitée searches are not billed per request.

Run it over 3 days to stay under the daily cap. It needs the cohort code deployed (release 2, section 10).

## 6. Hotel cost evidence for Codex (Task F)

**What production records.** `gv-verification-invocation` logs the planned hotel estimate and the live flight total. It does not log the live hotel price. The fields exist behind `GV_ANALYTICS_VERIFICATION_STAY_COSTS` (live `hotelsUsd`, `totalMinor`, first and final live hotel quote), which is off.

**Bounds from 150 V53 checks.** `gv-v54-hotel-bounds.json` in the shared notes, at a fixed C$1.36 per US$1:
- A verified check means live hotels were at most (protected − live flights).
- A failed budget check means they were more than that.
- 18 checks failed the budget after hotels. Only **4 prove the hotel cost more than planned**:
  - Barcelona twice, at 1.57× and 1.51× (US$525 planned);
  - Guatemala City, 1.49×;
  - Porto + Seville, 1.44×.
- In the other 14, live flights had already used the room the hotel estimate needed. Examples: Chișinău + Frankfurt, Mexico City and Dallas.
- "Mostly hotels" is therefore not established. Flights over plan explain most V53 budget failures.

**Not possible without new data:**
- **Season and stay length:** production logs no dates or nights (privacy).
- **Physical hotel location, tier and fee-inclusive total per stay:** not logged.
- **Nuitée Price Index:** excluded. Standing rule: no Price Index or restricted Nuitée data for estimates or ML.
- **Agoda supply:** per-city counts (properties, 3–4 star share, rating) are in `agoda-city-accommodation-summary.json` and can be joined by city.

**Proposal (owner decision 6):** set `GV_ANALYTICS_VERIFICATION_STAY_COSTS=on` for 14 days.
- It is free.
- It adds prices only, with no dates or identities.
- Codex then gets exact planned-vs-live hotel pairs by city, band, party and number of stops.

Do not raise all hotel estimates: the 4 proven cases are Barcelona and single cities.

## 7. Evidence handoff (Task G)

**Files** (shared notes, outside Git):
- `gv-v54-priced-evidence.json`, rebuilt read-only on 7 December from the fare-map table and a fresh copy of the YTO calendar matrix.
- `gv-v54-priced-evidence-SCHEMA.md`, its schema.

**Contents:**
- 12,349 rows:
  - 2,416 monthly-estimate;
  - 4,220 dated-cached;
  - 5,713 calendar-dated.
- All rows were unexpired at build.
- Every row carries `evidenceClass` and `isExactDatedProduct: false`. Monthly rows are never a price for a specific date. Live results are not stored.

**Coverage:** 279 of 293 markets are fresh in both directions (287 on 6 December; expiry removed 8). There are 10 return-only, 3 outbound-only and 1 with no rows. Events 009–011 target exactly these.

**Action for Codex:** re-run the V53 benchmark on this file instead of the 72-market calendar.

## 8. Gemini factual corrections (Task H)

**Source.** Gemini's `b9783db` on `audit/gemini-destination-data`: the manifest and the registry. It was revalidated from the final manifest, not the earlier 232-row check. Gemini's checkout was read, never modified.

| Check | Result |
|---|---|
| Manifest vs data | 101 changes give exactly 173 field changes: 69×2 coordinates, 25 time zones, 2 gateway fields, 1 airport name, 2 display names, 3 alias lists and 2 derived search-name lists. Nothing else changed |
| Format | Gemini's commit pretty-printed the 2.0 MB one-line file into 2.9 MB (97,737 lines). Rebuilt with in-place edits instead: +193 bytes, records identical to Gemini's (0 of 1,000 differ) |
| Time zones | All 25 valid IANA zones. 24 filled missing values. Mersin `Turkey` → `Europe/Istanbul` is the same offset under its canonical name |
| Coordinates | Plausibility checks (longitude vs UTC offset, distance from same-country cities) flag none. 48 of the 69 are planner markets |
| Large moves | 27 moves of 25 km or more. Most move from the airport to the city centre (Tokyo from Narita, Seoul from Incheon, Bangkok from Suvarnabhumi, Osaka from Kansai, Istanbul from IST). Two are real errors: Saint-Martin (Johannesburg's coordinates, 11,007 km) and Umueri (longitude sign, 1,520 km). Phnom Penh moves 161 km |
| Provenance | 25 time zones cite the IANA home page. 3 cite the GeoNames home page and most coordinates cite a GeoNames search URL, not a record. 3 text fixes cite the Unicode bidi report. Acceptable for factual fixes, weak for audit; ask Gemini for GeoNames record ids next time |
| Eligibility | Unchanged under production's settings: activation summary, registry summary and all 1,000 live-recommendation flags. City admission reads `unified-city-registry-1000.json`, which is untouched |
| Effect | Coordinates feed the optimizer's regional grouping and multi-city distances, not hotel quotes. The 48 market moves are at most 64 km (except Phnom Penh), so multi-city choices may shift slightly for those cities. Codex's replay should confirm before merge |
| Tests | `npm test` 131/131 and `test:repo` PASS, plus a new 4-test manifest check |

**Branch:** `data/v54-factual-corrections`, commit `d0e4245`.

**Held:**
- the 449 regional changes (Gemini's `9be2b63`), for impact testing;
- tourism scores, gateway promotions and airport changes (`7961193` and the Group 2 proposals).

**Caveat:** Agoda's stored `distanceKm` for moved cities still reflects the old point (for example, 11,004 km for Saint-Martin). It is informational only.

## 9. Live acceptance (Task I)

**When:** only after release 1, and again after Codex's approved corrections.

**Queries:** Toronto, guest path first (`pool=1`, one trip per page), at C$1,000, 1,500, 2,000, 2,500, 3,000, 4,000 and 5,000. For each budget:
- single city, flexible dates;
- single city, fixed dates (14 nights from 15 February);
- two cities, flexible dates;
- 2 adults, flexible dates.

Interests rotate (beaches, culture, food, nature). That makes 28 searches per arm.

**Arms:**
- **A0:** production now (version 50), run before step 1. It is the original baseline.
- **A1:** release 1. It should equal A0; any difference is drift or provider noise.
- **A2:** Codex's corrections.
- **Treatments:** E's arms (cohort only).

Guest and team cohorts are never pooled.

**Metrics:**
- verified trip success;
- distinct destinations shown, and the share of the most frequent destination (V53: Mexico City and Halifax were 39% of guest pages);
- multi-city completion;
- budget compliance;
- interest relevance (matched themes per shown trip);
- hotel estimate error (needs decision 6);
- Ignav requests per shown trip and per search, and requests spent on checks that failed the burden guard;
- latency p50 and p90;
- cost per successful recommendation.

**Cost:** at most 28 × 20 = 560 Ignav requests per arm (US$1.12); about 190 expected (US$0.38).

## 10. Owner approval checklist

All commands run from `C:\Users\Hassa\Downloads\globevoy-v53int` unless stated. "Rollback" restores the state before the step.

| # | Step | Command | Max charge | Expected benefit | Rollback |
|---|---|---|---|---|---|
| 1 | **Deploy the baseline** (no new setting) | see 10.1 | none | Ships #284, #288, #289, #291 inert; enables steps 2 and 5 | Redeploy version 50 code (10.1) |
| 2 | **Calendar collection**, 12 events | see 10.2 | 142 Ignav requests, US$0.284 | 14 markets regain both directions; LIS→OPO and intercity gaps filled | Unset the two flags; saved cells expire in 7 days |
| 3 | **Merge** #284, #288, #289, #291, #292 into `main` | merge `integration/v53-rc` | none | `main` equals production | Revert the merge |
| 4 | **AeroDataBox Pro**, one month | owner buys API.Market Pro; then 10.3 | US$7.50 | Schedule evidence for the 26 burden failures and 14 airports | Cancel; `--purge` raw data within 7 days |
| 5 | **Live acceptance A0 and A1** | section 9; A0 before step 1 | 2 × US$1.12 | Measured baseline | none (read-only searches) |
| 6 | **Hotel price logging**, 14 days | `node ops/release/set-lambda-settings.cjs --expected-code <current> --set GV_ANALYTICS_VERIFICATION_STAY_COSTS=on --apply --approved-by <name>` (script on `docs/v54-operations`) | none | Exact planned-vs-live hotel pairs for Codex | `--unset GV_ANALYTICS_VERIFICATION_STAY_COSTS` |
| 7 | **Release 2**: RC + V1 cohort + schedule module (+ data PR if approved) + Codex's fixes | rebuild and deploy as 10.1 | none | Enables E; carries Codex's corrections | Redeploy release 1's zip |
| 8 | **Nuitée experiment** (section 5) | set `NUITEE_V1_COHORT_SUBS` (owner, like the team list); switch arms with the settings script | 1,440 Ignav, US$2.88 | Measured answer on early stays, grace and deadline | Unset the cohort list and the two settings |
| 9 | **Gemini factual-corrections PR** | open a PR from `data/v54-factual-corrections` | none | 101 factual fixes, including two gross coordinate errors | Revert |
| 10 | **SerpApi** written permission, then the 24-search pilot | owner asks SerpApi | free tier | Independent duration and stop check | none |
| 11 | **Live acceptance A2** after Codex's corrections | section 9 | US$1.12 | Measured customer improvement | Redeploy release 1 |

Not requested and not prepared: global V2, the balanced archive (it failed its V53 gates), exact search inputs logging, regional data changes.

### 10.1 Deploy and smoke test (step 1)

```powershell
node ops/release/set-lambda-settings.cjs --show
# Expect codeSha256 QRMPf01P359l5g0UTitqeIeR8IvwQrQAo812Jx7DMp0=, 68 settings, configurationHash 859fa196a9bfa28ef48847a0.
$env:AWS_MAX_ATTEMPTS = "1"
aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://.cache/v54-base-b53bdec.zip --publish --query "[Version,CodeSha256]"
# Expect CodeSha256 oMNgUZA29tJBosxOJaSWDZcnkH65cXvtY5USjPZVq4Q=; description: "V54 baseline b53bdec (rollback: version 50)".
```

**Smoke tests:**
1. A guest search on globevoy.com, Toronto, C$2,500, flexible dates.
2. A team search with the owner's account.
3. In CloudWatch, both `gv-verification-invocation` events show the new `lambdaVersion`, status 200 and no `cohort` field.
4. A free check that #288's calendar safety code is live. An invalid run id is rejected before anything else, and version 50 cannot give that reason:

```powershell
aws lambda invoke --function-name globevoy-recommendations --cli-binary-format raw-in-base64-out --payload '{"globevoyJob":"ignav-calendar","origin":"YYZ","storeOrigin":"YTO","runId":"bad id!","dryRun":true,"jobs":[{"from":"LIS","to":"OPO","month":"2027-01","kind":"intercity"}]}' .cache/v54-smoke.json
```

Expect `"reason":"calendar-job-run-id-invalid"` in `.cache/v54-smoke.json`, with no request sent.

**Rollback:**

```powershell
aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://C:/Users/Hassa/Downloads/globevoy-v51int/.cache/v51-9bfbec8.zip --publish --query "[Version,CodeSha256]"
# Expect QRMPf01P359l5g0UTitqeIeR8IvwQrQAo812Jx7DMp0=
```

### 10.2 Calendar run (step 2; after step 1)

```powershell
$N = "$env:LOCALAPPDATA\Claude-Data\claude_pzs8sxrjxfjjc\side-session-notes\local_8226c0de-f297-406f-9d89-64149aa3e003\gv-v54-calendar-events"
node ops/release/set-lambda-settings.cjs --expected-code oMNgUZA29tJBosxOJaSWDZcnkH65cXvtY5USjPZVq4Q= --set IGNAV_CALENDAR_COLLECT=on --set IGNAV_CALENDAR_APPROVED=true --apply --approved-by <name>
node ops/ignav/run-calendar-events.cjs "$N\run" "$N\v54-cal-000-validate.json" --run
# Expect 1 request, saved cells > 0. Run the same line again: expect 0 requests (resume). Stop if not.
node ops/ignav/run-calendar-events.cjs "$N\run" "$N\v53-cal-001.json" "$N\v53-cal-002.json" "$N\v53-cal-003.json" "$N\v53-cal-004.json" "$N\v53-cal-005.json" "$N\v53-cal-006.json" "$N\v53-cal-007.json" "$N\v53-cal-008.json" "$N\v54-cal-009-expired-directions.json" "$N\v54-cal-010-expired-directions.json" "$N\v54-cal-011-expired-directions.json" --run
node ops/release/set-lambda-settings.cjs --expected-code oMNgUZA29tJBosxOJaSWDZcnkH65cXvtY5USjPZVq4Q= --unset IGNAV_CALENDAR_COLLECT --unset IGNAV_CALENDAR_APPROVED --apply --approved-by <name>
```

`set-lambda-settings.cjs` is on `docs/v54-operations`. Copy it into `globevoy-v53int`, or run it from `globevoy-v54docs`.

### 10.3 Schedule pilot (step 4; after purchase)

```powershell
cd C:\Users\Hassa\Downloads\globevoy-v54sched
$A = "YYZ:America/Toronto,LIS:Europe/Lisbon,OPO:Europe/Lisbon,MAD:Europe/Madrid,BCN:Europe/Madrid,AGP:Europe/Madrid,PRG:Europe/Prague,RMO:Europe/Chisinau,WAW:Europe/Warsaw,VNO:Europe/Vilnius,CMN:Africa/Casablanca,RAK:Africa/Casablanca,HKT:Asia/Bangkok,DPS:Asia/Makassar"
node ops/schedules/collect-schedules.cjs --airports $A --from 2027-01-11 --to 2027-01-17 --units-per-call 2 --usd-per-unit 0.0015 --max-requests 196 --max-units 392 --max-usd 0.6
# Then, with SCHEDULE_COLLECT=on and ADB_API_KEY set in the operator's shell only: the same line plus --run --approved-by <name> --plan <plan> --retain-days 7; repeat for 2027-03-08..14; then --derive.
```

## 11. Phase 2 production changes (7 December 2026)

### 11.1 Temporary Ignav daily cap for benchmark F1 (owner-authorised, restored)

`IGNAV_QUOTA_DAILY` 670 → 1,200 → 670.
- The Lambda setting (revision-guarded) and the Ignav stop row's fingerprint were changed together each way
  (`8c3752d7…` ↔ `141a37b1…`). F1 stopped at a daily count of 900, keeping the 300-request customer reserve.
- The monthly (4,750) and calendar (1,090) caps were never changed.
- Restored and verified: 68 settings, hash `859fa196a9bfa28ef48847a0`, original fingerprint. The last restore ran
  by hand after an expired AWS session blocked the automatic one; the cap stayed at 1,200 for about 7 minutes after
  the run.
- F1 spend: 141 Ignav fare requests (US$0.28).

### 11.2 Flight-quality (layover) rule for every live check (owner-approved)

Applied 17:10:47 UTC with `set-lambda-settings.cjs --apply`, revision-guarded. Code unchanged
(`PRtAYfuR2tAf7E9rPcq4pjvpodgp+WwkKI78pKDEsu0=`, version 53, main `47e3dbd`).

| Setting | Before | After |
| --- | --- | --- |
| `FARE_MAP_LAYOVER_RULE` | unset | `on` |
| `FARE_MAP_MAX_STOPS` | unset | `2` |

Settings 68 → 70; hash `859fa196a9bfa28ef48847a0` → `23d94e8c07a472bc418e8fab`. The quota fingerprint is unchanged
(`8c3752d7…`, matches the stop row).
- Effective rule, V1 and V2: each connection under 4 h, at most 2 stops, nonstop preferred within 15%.
- Accepted side effect: Planner V2 team searches go from 1 stop to 2.
- Evidence: the F1 matched benchmark (27 Toronto cases; 0 trips with a connection over 4 h against 12; trips shown
  25 against 25; median price unchanged) and an offline replay (3.9% of cached legs without an acceptable fare).

Rollback (one command, returns to hash `859fa196…`):

```
node ops/release/set-lambda-settings.cjs --expected-code 'PRtAYfuR2tAf7E9rPcq4pjvpodgp+WwkKI78pKDEsu0=' \
  --unset FARE_MAP_LAYOVER_RULE --unset FARE_MAP_MAX_STOPS --apply --approved-by <owner>
```

Roll back if the no-trip rate rises above the V54 A2 baseline, a 5xx appears, Ignav requests per search rise more
than 25%, or budget protection regresses.

## 12. Production settings tooling: what the settings script refuses

`ops/release/set-lambda-settings.cjs` changes feature settings only. It refuses the following names before the AWS CLI
starts. The checks are in `tests/backend/production-settings-tooling.test.cjs`.

| Refused | Examples | Where it changes instead |
| --- | --- | --- |
| Credential-like names (`KEY`, `SECRET`, `TOKEN`, `PASSWORD`, `SUBS`) | `SERPAPI_API_KEY`, `NUITEE_V1_COHORT_SUBS` | The approved secret process |
| Settings outside this release | `PLANNER_V2` (the public switch), `PLANNER_V2_BALANCED_ARCHIVE_*` | Their own owner decision |
| Provider quota settings | `IGNAV_QUOTA_*`, `SERPAPI_QUOTA_*`, any `<PROVIDER>_QUOTA_*`, `IGNAV_CONTROL_TABLE` | Section 12.1 |
| Production-sensitive (infrastructure) settings | `AWS_*`, `LAMBDA_*`, `NODE_*`, `COGNITO_*`, and `*_TABLE`, `*_BUCKET`, `*_QUEUE`, `*_REGION`, `*_ACCOUNT`, `*_ENDPOINT`, `*_HOST`, `*_DOMAIN`, `*_ORIGIN(S)`, `*_CORS`, `*_CLIENT_ID` | Infrastructure change, reviewed separately |

### 12.1 Coordinated quota change (settings + stop row, together)

The quota engine (`backend/services/providers/shared/provider-quota.js`) hashes the quota settings into a configuration
fingerprint. These are the account, period, start, daily, billing and units settings, plus the hourly setting when it
is set. Every reservation checks that the stop row `IGNAVSTOP#<IGNAV_QUOTA_ACCOUNT>` (`sk = control`) is enabled and has
`configuration` equal to that fingerprint. A quota setting changed on its own therefore makes every Ignav call fail closed.
Changing the stop row needs operator credentials, because the Lambda role is denied writes to it. That is why the settings
script refuses quota names. The 11.1 change (`IGNAV_QUOTA_DAILY` 670 → 1,200 → 670) followed these steps, one owner-approved
procedure each way:

1. **Record.** Run `set-lambda-settings.cjs --show` and note the CodeSha256, the settings count and the configuration hash.
   Read the stop row and note `enabled` and `configuration` (the old fingerprint).
2. **Compute.** Compute the old and new fingerprints offline: build the environment from the current settings with the one
   quota value changed, then read `require('./backend/services/providers/flights/ignav/ignav-quota')._internal.config(env).fingerprint`.
   Check that the old one equals the stop row's. Stop if it does not.
3. **Change the setting.** Use `aws lambda update-function-configuration --revision-id <RevisionId just read>` with the full
   variable set from a private temp file that is deleted afterwards. Never print values. `AWS_MAX_ATTEMPTS=1`.
4. **Update the stop row conditionally.** Run immediately after step 3:
   `aws dynamodb update-item --table-name <IGNAV_CONTROL_TABLE> --key '{"pk":{"S":"IGNAVSTOP#<account>"},"sk":{"S":"control"}}' --update-expression "SET #c = :new" --condition-expression "#c = :old AND #e = :yes" --expression-attribute-names '{"#c":"configuration","#e":"enabled"}' --expression-attribute-values '{":new":{"S":"<new>"},":old":{"S":"<old>"},":yes":{"BOOL":true}}'`.
   If the condition fails, restore the setting (step 6) and stop.
5. **Verify.** Run `--show` and check that the hash changed only by the intended setting. The fingerprint computed from the
   live settings must equal the stop row's, and the row must still be enabled. Run one search: it returns trips and the
   `IGNAV#<account>` counters rise by the requests sent.
6. **Restore.** Use the same steps in reverse: the setting back to its recorded value (revision-guarded), then the stop row
   back to the old fingerprint, conditional on the new one. Verify that the settings count, the configuration hash and the
   fingerprint equal the values recorded in step 1. If an automated restore cannot run (for example, the AWS session
   expired), restore by hand at once and record how long the change stayed in place, as 11.1 does.

Never change the monthly (`IGNAV_QUOTA_BILLING`) or purpose caps in the same procedure as a temporary daily change.
