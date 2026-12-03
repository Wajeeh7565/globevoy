# GV-IGNAV-CALENDAR: fare calendar collector (GV-REC-V2-010)

**Status:**
- Offline. Fixtures and tests only.
- Production collection and paid refresh are disabled. Every flag is off, scheduled runs also need operator approval, and the Ignav source refuses every request (see below).

## Why
The fare map gives one cached price per route and month. Flexible-date discovery, intercity legs and the future V2 joint planner need prices **per date**:
- for outbound and return legs (origin to X and X to origin);
- for intercity legs (X to Y);
- with stops, duration and how old each price is.

## Components
| File | Role |
|---|---|
| `domain/calendar/calendar-matrix.js` | The calendar: one cell per directed pair and date, `{priceUsd (1 adult, one way), stops, durationMinutes, observedAt}`. See the bullets below the table |
| `domain/calendar/calendar-priorities.js` | Chooses which pair-months to refresh within a request budget. See the bullets below the table |
| `domain/calendar/calendar-collector.js` | Scheduled and on-demand collection, `calendarRows` and `mergeRowMaps`. See the bullets below the table |
| `providers/flights/ignav/ignav-calendar-source.js` | Ignav flexible search ("cheapest dates", up to 31 dates per pair). **Not integrated:** its response fields (price basis, stops, duration, one-way or return) are an assumption in GV_REC_V2_STRATEGY §4 and must first be confirmed from Ignav's documentation. Until then it refuses every request |
| `fare-map-optimizer.js` (shared with GV-SERPAPI-DISCOVERY) | Accepts `ignav-calendar` rows only when they are marked `estimateOnly`, up to 28 days old (the calendar's own freshness policy, instead of the 3-day cached-fare limit). Their legs stay `ESTIMATED` and need live verification |
| `generated-tour.js` | With `IGNAV_CALENDAR_READ=on` and a loaded matrix (`options.calendarMatrix`), calendar rows join the SerpApi discovery rows. No matrix is loaded in production yet, so this is inert there |

**`calendar-matrix.js`**
- **Dedupe:** a newer observation replaces an older one; at the same observation time the cheaper price wins.
- **Freshness:**
  - Months 0–2 are refreshed weekly, months 3–6 every two weeks, and hot pairs every 3 days.
  - A stale cell is still offered as a flagged prior.
  - A cell older than twice its limit is dropped, and so are past dates.
- **V2 planner:** reads it through `lookup(from, to, date)` and `datesFor(from, to, range)`.
- **Current optimizer:** reads it through `rowsFor(from, month)`.
- **Export:** JSON round trip for S3 or DynamoDB later.

**`calendar-priorities.js`**
- One request covers one pair-month.
- **Score:** demand (log-damped) × need (1 − fresh coverage) × horizon (near months first) × kind (outbound and return legs before intercity) × hot.
- A month that is already fresh is never requested.

**`calendar-collector.js`**
- Requests for the same pair-month are coalesced, and every request is reserved as Ignav purpose **`calendar`**. The purpose cap stops calendars from starving live checks.
- **Scheduled run:** within `IGNAV_CALENDAR_MAX_REQUESTS` and a deadline. It stops as soon as the spending guard refuses. A dry run prints the plan without sending anything.
- **On demand:** at most 2 pair-months per search (`IGNAV_CALENDAR_ON_DEMAND_MAX`), and only with at least 4 s left.

## Flags (all off)
| Flag | Effect |
|---|---|
| `IGNAV_CALENDAR_COLLECT=on` | Scheduled collection may run. It also needs `{ approved: true }` and an integrated source |
| `IGNAV_CALENDAR_ON_DEMAND=on` | Searches may refresh a few missing pair-months |
| `IGNAV_CALENDAR_READ=on` | The optimizer reads calendar cells as estimated fares |
| `IGNAV_CALENDAR_MAX_REQUESTS` | Budget per scheduled run (default 100, at most 1,000) |

## Cost (from the hybrid design, an estimate)
- About 3,500 calendar requests a month for Toronto, at US$0.002 each, which is about US$7.
- That fits inside the approved Ignav cap (10,000 a month) only with a calendar purpose cap, for example `IGNAV_QUOTA_PURPOSE_CAPS=calendar:3500`.
- The owner's Ignav dashboard limit of US$10 is unchanged and remains the outer bound.

## Tests (`tests/backend/ignav-calendar.test.cjs`, 9, synthetic cells)
- **Matrix:** dedupe and validation, freshness policy and stale handling, the outbound/return/intercity matrix and date ranges.
- **Prioritisation:** order, budget, and no requests for fresh months.
- **Collector gating:** off by default, needs approval, the real source refuses, dry run.
- **Scheduled runs:** stay within budget, use the calendar purpose, ignore cells for another pair, and share coverage across runs.
- **Spending guard:** a run stops when the guard refuses.
- **On demand:** gated, capped and coalesced.
- **Optimizer integration:** calendar rows are planned, and their legs stay `ESTIMATED` and need verification.

## Remaining before production (each needs owner approval)
1. Confirm the flexible-search response fields from Ignav's documentation (a free read) and implement `fetchMonth`.
2. Add a matrix store (S3 or DynamoDB; storage of Ignav data is permitted in writing) and a loader for `options.calendarMatrix`.
3. Set the purpose cap, an EventBridge schedule, `IGNAV_CALENDAR_COLLECT=on` with approval, and then `IGNAV_CALENDAR_READ=on` after a shadow comparison with live prices (V2-011 calibration).
