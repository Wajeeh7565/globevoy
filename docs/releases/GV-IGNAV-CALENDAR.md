# GV-IGNAV-CALENDAR: fare calendar collector (GV-REC-V2-010)

**Status:**
- The Ignav adapter, matrix store, scheduled job and search-time loader are implemented and tested offline (fake fetch, in-memory store).
- Paid collection is **disabled**: every flag is off, the job also needs `IGNAV_CALENDAR_APPROVED=true` and a bucket, and the EventBridge template is created DISABLED and is not deployed. No Ignav calendar request has been sent.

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
| `providers/flights/ignav/ignav.js` `searchCheapestDates` | `POST /api/fares/cheapest-dates` (contract below). Charged to the spending guard as a **fare** request with purpose `calendar` |
| `providers/flights/ignav/ignav-calendar-source.js` | One pair-month per request: the month from today (or the 1st) to its last day, one adult, `max_stops` 1. Past months are skipped without a request |
| `domain/calendar/calendar-store.js` | Gzipped JSON per origin at `<IGNAV_CALENDAR_PREFIX>/<ORIGIN>/matrix.json.gz` in `IGNAV_CALENDAR_BUCKET`. Conditional writes (ETag); on a conflict it re-reads, merges cell by cell and retries (3 attempts). `cachedLoader`: one read per origin per instance per `IGNAV_CALENDAR_CACHE_MS` (10 min); on a read error the last good matrix, or none |
| `domain/calendar/calendar-job.js` | Scheduled handler. Event `{origin, destinations?, months?, maxRequests?, dryRun?}`; destinations from the event or the origin's shortlist. Refuses without origin, store, destinations, `IGNAV_CALENDAR_COLLECT=on` or `IGNAV_CALENDAR_APPROVED=true`. Saves only after a successful run |
| `ops/ignav/calendar-schedule-template.yml` | EventBridge rule, Mondays 06:00 UTC, **State: DISABLED**. Not deployed |
| `fare-map-optimizer.js` (shared with GV-SERPAPI-DISCOVERY) | Accepts `ignav-calendar` rows only when they are marked `estimateOnly`, up to 28 days old (the calendar's own freshness policy, instead of the 3-day cached-fare limit). Their legs stay `ESTIMATED` and need live verification |
| `generated-tour.js` | With `IGNAV_CALENDAR_READ=on`, calendar rows join the discovery rows. The matrix comes from `options.calendarMatrix` or, failing that, the bucket through the cached loader. It is a promise, so like SerpApi discovery it never blocks the search (GV-DISCOVERY-NONBLOCKING). No bucket is configured in production: inert there |

## Ignav contract (confirmed from Ignav's public OpenAPI, https://ignav.com/api/openapi.json, 3 December 2026)
- **Request:** `origin`, `destination`, `departure_date_range {start, end}` (1–31 dates, inclusive), `stay_days` (omitted: one way), `adults`, `children`, `infants_in_seat`, `infants_on_lap`, `cabin_class`, `max_stops` (0–2), bag counts, `max_price`, time windows, `market` (default US). We send origin, destination, the range, `adults: 1`, `max_stops: 1`, `market: US`.
- **Response:** `{origin, destination, dates: [{departure_date, return_date|null, price: {amount, currency, status: verified|unverified}|null, status: priced|no_price}], observed_at|null}`. The price is the lowest qualifying whole-trip fare for the party.
- **Not returned:** stops and duration. Cells keep `stops: null`, `maxStops` (the filter sent) and `durationMinutes: null`; the optimizer reads `maxStops` as an upper bound. `priceStatus` keeps verified/unverified.
- **Rejected:** `no_price` dates, dates outside the range, non-USD prices (never converted) and non-positive amounts; counted in `skipped`. A response for another pair is refused (`ignav-calendar-response-mismatch`).
- **Correction to GV_REC_V2_STRATEGY §4:** the calendar endpoint is `cheapest-dates`, not the "flexible" search. `/api/fares/search` is the multi-leg / open-jaw search and is not used here.

## Freshness review (28-day allowance)
- The optimizer accepts calendar rows up to 28 days old, but **`rowsFor` decides what is offered**: a row older than its policy limit (7 days for months 0–2, 14 days for months 3–6, 3 for hot pairs) is `freshness: 'stale'`, and one older than twice the limit is dropped. So in practice the oldest offered row is 14 days (near months) or 28 days (months 3–6).
- **Stale is a planning estimate, not an observation:** its `priceUsd` carries a 10% margin (`staleMargin`), the observed price is kept as `observedPriceUsd`, and the leg evidence carries `calendarFreshness` and `observedPriceUsd`. A cell whose `observed_at` was missing (fetch time used) is always stale.
- Every calendar leg stays `ESTIMATED` and needs live verification before a price is shown as confirmed, fresh or not.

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
| `IGNAV_CALENDAR_COLLECT=on` | Scheduled collection may run. The job also needs `IGNAV_CALENDAR_APPROVED=true` and a bucket |
| `IGNAV_CALENDAR_APPROVED=true` | Operator approval for paid collection (unset) |
| `IGNAV_CALENDAR_BUCKET`, `IGNAV_CALENDAR_PREFIX`, `IGNAV_CALENDAR_CACHE_MS` | Matrix store (unset: no store, nothing read) |
| `IGNAV_CALENDAR_ON_DEMAND=on` | Searches may refresh a few missing pair-months |
| `IGNAV_CALENDAR_READ=on` | The optimizer reads calendar cells as estimated fares |
| `IGNAV_CALENDAR_MAX_REQUESTS` | Budget per scheduled run (default 100, at most 1,000) |

## Cost (from the hybrid design, an estimate)
- About 3,500 calendar requests a month for Toronto, at US$0.002 each, which is about US$7.
- That fits inside the approved Ignav cap (10,000 a month) only with a calendar purpose cap, for example `IGNAV_QUOTA_PURPOSE_CAPS=calendar:3500`.
- The owner's Ignav dashboard limit of US$10 is unchanged and remains the outer bound.

## Tests (`tests/backend/ignav-calendar.test.cjs`, 18; synthetic cells, fake fetch, in-memory store)
- **Matrix:** dedupe and validation, freshness policy and stale handling, the outbound/return/intercity matrix and date ranges.
- **Prioritisation:** order, budget, and no requests for fresh months.
- **Collector:** gating and dry run, scheduled runs within budget with the calendar purpose, stopping at a guard refusal, on-demand limits and coalescing.
- **Adapter:** the exact request body, priced/no_price/currency/range handling, identity mismatch, missing `observed_at`, invalid ranges never sent, charged as a fare, a guard refusal sends nothing.
- **Source:** month windows from today, past months skipped.
- **Freshness review:** stale margin and observed price, unknown observation time, flags kept through persistence.
- **Store and loader:** concurrent writes merged, gzip layout, one read per TTL, last good matrix on error.
- **Job:** every refusal, and an approved run saves what it collected.
- **Optimizer integration:** calendar rows are planned, their legs stay `ESTIMATED` and need verification; 7-day rows accepted, cached fares keep the 3-day limit.

## Remaining before production (each needs owner approval)
1. Create the bucket (or reuse the fare-map bucket with a prefix) and grant the Lambda read/write on that prefix.
2. Set `IGNAV_QUOTA_PURPOSE_CAPS=calendar:<n>` so calendars cannot starve live checks.
3. Run the job once with `dryRun: true`, then once approved with a small `maxRequests` (for example 20, about US$0.04), and inspect the stored cells.
4. Deploy the schedule template (enable the rule) and set `IGNAV_CALENDAR_COLLECT=on`, `IGNAV_CALENDAR_APPROVED=true`.
5. Shadow-compare calendar prices with live verification (V2-011 calibration) before `IGNAV_CALENDAR_READ=on`.
