# GV-REC-WEEK1: quick fixes (zero extra supplier cost)

Branch `gv-rec-week1`. It is based on `gv-rec-availability-004` (Option A) with `origin/main` f98151e merged in, which includes the containment reversal. Every new setting is **off by default**. Nothing is deployed.

## What was built

| Fix | Setting (off by default) | What it does | Extra supplier cost |
|---|---|---|---|
| Layover rule (30 Nov meeting) | `FARE_MAP_LAYOVER_RULE=on`; `FARE_MAP_MAX_CONNECTION_MIN` (default 240, always under 24 h); `FARE_MAP_MAX_STOPS` (default 1); `FARE_MAP_DIRECT_PREMIUM_PCT` (default 15) | From the itineraries Ignav returned, a live leg uses the cheapest one whose connections are all under 4 hours. A direct flight is preferred when it costs at most 15% more. Connections of 4–24 hours are rejected. Connections of 24 hours or more are **flagged as stopover opportunities** (airport, hours, price, same ticket) in `summary.stopoverOpportunities`, never shown as ordinary flights. If nothing passes, the leg fails (`no-fare-within-layover-rule`). | None: it chooses among itineraries already returned (up to 12 per leg) |
| Same results for the same search on the same day | `FARE_MAP_STABLE_RESULTS=on` | The variety seed becomes a hash of the search inputs and the UTC day, the same for every visitor. Before, outside the Toronto band it used `Math.random()`, the engine's only randomness | None |
| No duplicate routes | `FARE_MAP_DEDUPE_ROUTES=on` | Every page's verification queue keeps each route once (member fill already did this for members) | Saves checks |
| Short trips under about C$1,000 | `FARE_MAP_SHORT_TRIPS=on` (`FARE_MAP_SHORT_TRIPS_BELOW_USD`, default 740) | The normal search also tries 2- and 3-night trips, within each city's minimum nights | None |
| Separate spending budgets | `IGNAV_QUOTA_PURPOSE_CAPS=calendar:N,booking-link:N` | The existing quota guard gets its own counter per purpose, so future calendar collection can never use the units live checks need. Malformed values fail closed; unset changes nothing; the stop-row fingerprint is unchanged | None |
| Option A (from AVAILABILITY-004) | `FARE_MAP_MEMBER_FILL=initial` | 4–5 first-round checks for signed-in users | Up to about 0.4 more requests per member search on average, within the cap of 20 |

Files changed:
- `backend/services/domain/live-fares/flight-quality-rule.js` (new)
- `backend/services/domain/live-fares/ignav-live-fares.js`
- `backend/services/domain/live-fares/verification-session.js` (`stableSearchSeed`)
- `backend/services/domain/fare-map/fare-map-optimizer.js` (stable seed, short trips)
- `backend/services/domain/tours/generated-tour.js` (dedupe for every page)
- `backend/services/providers/flights/ignav/ignav-quota.js` (purpose caps)
- `scripts/run-tests.mjs`
- Tests:
  - `tests/backend/flight-quality-rule.test.cjs` (new, 5 tests)
  - two layover integration tests in `tests/backend/ignav-live-fares.test.cjs` (a short connection over a long one; a stopover flagged, never used)
  - a purpose-cap test in `tests/backend/ignav-cost-controls.test.cjs`
  - stable-results and short-trip tests in `tests/backend/verification-stage1.test.cjs`

Checks: `npm run test:repo` PASS; `npm run test:backend` PASS, including all of the above.

## Layovers: what was agreed and how week 1 handles it

On 30 November Vamsi proposed connections under about 4 hours, or stopovers of about a day or longer, and Mehdi agreed. Mehdi also wants long layovers turned into a chance to visit another city rather than time lost at an airport.

| Connection | Week 1 behaviour | Later (V2) |
|---|---|---|
| Direct | Preferred when within 15% (configurable) of the cheapest acceptable fare | Same |
| Under 4 h (configurable, always under 24 h) | Normal connection | Same |
| 4–24 h | Rejected | Rejected |
| 24 h or more | Not shown as a flight; recorded as a stopover opportunity | GV-REC-V2-021 plans it as a real stay: hotel, city-specific nights, entry rules, onward flight, whole budget |

Two rules apply to every stopover:

- **Only same-ticket connections are protected.** A long same-ticket connection is flagged, not booked. A stopover built from two separate tickets is shown as two bookings with a clear warning that a missed connection between them is not protected.
- **No extra supplier requests in week 1.** The rule uses only itineraries Ignav already returned, and the offline tests make no supplier requests.

## Offline before/after

**Setup:**
- Production settings as of 2026-12-02 21:09 UTC: containment reverted, Price Index and hotel memory loaded from the fare snapshot, opportunity catalogue on.
- Toronto at C$700–10,000; 1 and 2 adults; 3 seeds; normal and 10%-timeout scenarios; 96 searches per variant.
- *base* = production as it is; *week1* = all the fixes above plus Option A.

| | Guests: base | Guests: week 1 | Signed-in: base | Signed-in: week 1 |
|---|---|---|---|---|
| Average distinct trips | 0.73 | 0.73 | 1.46 | **1.53** |
| Empty pages | 27.1% | 27.1% | 29.2% | 29.2% |
| Pages with a duplicate route | 0 | 0 | **5** | **0** |
| Requests per search, average / max | 8.3 / 17 | 8.4 / 17 | 8.6 / 20 | 9.4 / 20 |
| p95 latency | 16.2 s | 16.4 s | 16.6 s | 16.5 s |
| Budget violations | 0 | 0 | 0 | 0 |

**Signed-in by budget** (average trips, base → week 1):

| Budget (C$) | Base | Week 1 |
|---|---|---|
| 1,000 | 0.58 | 0.50 |
| 1,200 | 0.83 | **1.00** |
| 1,500 | 1.58 | **1.83** |
| 2,000 | 2.25 | **2.50** |
| 3,000–10,000 | — | unchanged |

Guest pages differed in 4 of 96 cases, which is within the timing noise measured in AVAILABILITY-004.

**What the offline test cannot show:**
- **Layover rule:** the harness returns direct flights only, so the rule never triggers offline. Its effect is proven by the unit and integration tests, not by this run.
- **Stable results:** the harness already passes a fixed seed. The unit test proves that two visitors get the same pool.

**Honest negative result: short trips did not open C$700 or C$1,000.** At C$700 the planner builds 115 complete routes and all 115 still fail the 90% gate, at 2–3 nights too. No 2–3 night trip was shown at any budget. The cause is the planning margins: hotels × 1.3, plus estimated return fares × 1.3 (× 1.5 when the return is mirrored). That is the weeks 2–5 price work (Ignav calendar, correction ratios). Keep the setting off until then; it is harmless but does nothing yet.

## Enabling in production (each step needs owner approval; none has been done)

1. **Spending cap first.** The live Lambda has **no `IGNAV_QUOTA_*` settings today**, so Ignav spending is not capped.
   - Follow `docs/GV_COST_001_RELEASE.md` and `ops/ignav/release.env.example`: provision the ledger from `ops/ignav/control-template.yml`, then compute the fingerprint with `ignav-quota._internal.config(env).fingerprint`.
   - Seed the stop row `IGNAVSTOP#<account>` with `enabled=false`, check stopped-state behaviour, then enable.
   - Proposed values for US$20 a month at US$0.002 per request: `IGNAV_QUOTA_BILLING=10000`, `IGNAV_QUOTA_DAILY=670`, `IGNAV_QUOTA_FARE_UNITS=1`, `IGNAV_QUOTA_LINK_UNITS=1`, `IGNAV_QUOTA_WARN_PERCENT=50,80,95`, `IGNAV_QUOTA_PERIOD=monthly` with the account's renewal anchor.
   - Leave `IGNAV_QUOTA_PURPOSE_CAPS` unset until the calendar collector exists. Then use `calendar:3500,booking-link:500`.
2. **Deploy** this branch with every new flag off, using the normal backend runbook. Behaviour is identical with the flags off: the tests and the offline base run confirm it.
3. **Turn on, one at a time,** each as a single read-merge-revision-guarded environment change, watching `gv-verification-invocation` for 48 hours between steps:
   1. `FARE_MAP_DEDUPE_ROUTES=on` and `FARE_MAP_STABLE_RESULTS=on`. Low risk.
   2. `FARE_MAP_MEMBER_FILL=initial`.
   3. `FARE_MAP_LAYOVER_RULE=on` (4 h normal connection, 15% direct premium). Watch for more `flights-not-all-live` failures: fewer trips may pass, which is the intended trade (no 4–24 h layovers). Count `stopoverOpportunities` to size the V2 stopover feature.
4. **Roll back** by removing the setting and publishing a version.

## Still with the owners

- File Nuitée's written permission for the restored Price Index, hotel memory and catalogue (see `docs/recs-v2/` reversal document).
- Approve the spending cap and each flag above.
- Decide the 10% reserve at small budgets: it does not open C$700 on its own, but it adds to the margins.
