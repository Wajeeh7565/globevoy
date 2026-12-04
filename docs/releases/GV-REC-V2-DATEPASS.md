# GV-REC-V2-DATEPASS: Planner V2 reads the fare collector's date pass (offline; not deployed)

**Status:** implemented and benchmarked offline on `feat/v2-date-pass`, 4 December 2026.
- Behind `PLANNER_V2_DATE_PASS` (default off). Not deployed.
- No provider request. Only read-only DynamoDB queries were used to build the local benchmark copy.

## 1. Why
**What the collector already stores:** daily, one-way Travelpayouts prices from its free month-matrix "date pass".
- Rows: `D#<ORIGIN>#<YYYY-MM>`, one item per route, with dates, prices, stops and duration.
- 7-day lifetime.
- Only the current engine reads them, for flights home (`FARE_MAP_ROUTE_DATES=on`).

**Planner V2:**
- Reads the fare map's main rows (one date per route and month) for the origin and the 24 cheapest-reached cities.
- From Toronto those 24 cities are all North American. V2 therefore had no European intercity legs other than the Ignav calendar's few pairs.
- On 4 December, European date-pass partitions held 43–250 routes per month, observed 27 November to 3 December. For example, Porto→Madrid was nonstop, 70–75 minutes.

## 2. Change
**Store** (`fare-map/fare-map-dates.js`): `readDatePassFrom(origin, month)` makes one Query of at most 250 items, one page.
- It drops items:
  - past their TTL;
  - observed in the future;
  - observed more than 7 days ago;
  - for dates before today.
- Each record keeps:
  - its direction (origin → destination);
  - its observation time;
  - its stops and duration.
- A partition cut by the limit is counted (`truncated`).

**Fare book** (`planner-v2/fare-book.js`):
- Date-pass rows become source `travelpayouts-date-pass`, with the same rank as a cached row observed on that date.
- A fresh calendar cell still wins.
- Rows are never mirrored between two cities or moved across directions.
- The source is separate, so use and accuracy can be measured apart. `flight-price-memory` already keeps observations from other sources out of the cached-fare ratio.

**Calibration** (`planner-v2/flight-calibration.js`):
- `travelpayouts-date-pass` inherits the `travelpayouts-cached` row (1.89) unless the setting lists it separately. It is the same provider cache.
- Planning it uncalibrated would make Travelpayouts fares look cheaper only because they came through the date pass.

**Reads** (`planner-v2/v2-optimizer.js`), only with `PLANNER_V2_DATE_PASS=on`:
- The 24 fare-map city reads (`PLANNER_V2_CITY_READS`) are unchanged: same cities, same partitions (tested).
- Date-pass partitions are read within their own cap: `PLANNER_V2_DATE_PASS_READS`, default 24 partition reads, at most 60, always whole cities across the search's months.
- Read order:
  1. European cities the origin reaches that have an observed flight home (those can close a trip), cheapest first;
  2. other European cities;
  3. the origin;
  4. the other cities already read.
- Reads run within the same load deadline.
- The search log adds `reads.datePass` (partitions, rows, cities, European cities, failures, truncated) and `fareBook.datePass`.
- **Permissions:** none needed. The Lambda role already has `dynamodb:Query` on `globevoy-fare-map`.

## 3. Benchmark against V47 (identical data)
- **Data:**
  - the production fare-map snapshot and Toronto calendar used for the FIX-4 replay;
  - plus the 24 date-pass partitions V2 would read (Lisbon, Málaga, Porto, Barcelona, Madrid and Paris, December–March), copied once.
- **Clock:** fixed at 07:20 UTC.
- **Settings:** V47's (FIX-4 on, calibration 1.89).
- **Measure:** every trip judged by the final guard as rebuilt.

| | V47 C$2,500 | + date pass | V47 C$3,000 | + date pass |
|---|---|---|---|---|
| 2-city trips found / guard-feasible | 76 / 76 | **173 / 173** | 437 / 437 | 242 / 242 |
| 3-city trips found / guard-feasible | 0 | 0 | 36 / 30 | **309 / 277** |
| 1-city trips found | 509 | 371 | 6 | 5 |
| Date-pass partitions / rows read | 0 | 24 / 36,998 | 0 | 24 / 36,998 |
| Fare-map partitions read | 100 | 100 | 100 | 100 |
| V2 planner time (offline) | 563 ms | 792 ms | 641 ms | 835 ms |

**Verification order (top 4–6):**

| Budget | V47 | + date pass |
|---|---|---|
| C$2,500 | LIS>MAD [4,4], CUN, BOG, GUA, SJO, BOS | BCN, MEX, CHI, BOG, GUA, LIS>AGP [4,4] |
| C$3,000 | BCN>LIS [5,5], MEX, FLL, NYC>MIA [4,4] | **OPO>MAD>LIS [4,4,3]**, FLL, MEX, OPO>BCN [4,7] |

**Every trip in every order passes the guard as rebuilt.**

**Evidence quality** (legs of the 12 ranked trips at C$3,000):
- **V47:**
  - 31 Ignav calendar;
  - 2 cached, observed date;
  - 2 cached, moved date;
  - 1 cached, mirrored.
- **With the date pass:**
  - 25 Ignav calendar;
  - **15 date pass** on their observed date, none mirrored;
  - 1 date pass, moved date;
  - 1 cached, observed date;
  - 1 cached, mirrored.
- All 16 date-pass legs carry the provider's stop count (nonstop).
- Intercity legs (Porto→Madrid, Madrid→Lisbon, Porto→Barcelona) are now priced from observed dated nonstop fares, rather than from the calendar's few pairs or not at all.

**Affordability:**
- Every trip is within the limit with the same calibration and margin. Nothing is relaxed.
- At C$2,500 the date pass also makes Barcelona (single city) cheaper to plan, which places it ahead of the multi-city trip. Ranking is unchanged and decides that.

**Reads and latency in production terms:**
- 24 more Queries per search, in parallel, about 40 KB each (about 1 MB per search).
- Planner time +190–230 ms offline. The DynamoDB round trips are parallel and within the existing load deadline.
- No provider requests; verification demand is unchanged (same send cap).

## 4. Limits
- **Truncation:** only Paris for December was cut at 250 routes. The cut is alphabetical, and its count is logged.
- **Dates:** the date pass holds the 30 cheapest routes of each origin as the collector chose them, refreshed weekly with a 7-day lifetime. When the collector has not run, rows expire and V2 plans exactly as V47.
- **Market codes:** rows use market codes (for example LON, PAR). Airport-specific products (for example YTZ against YYZ) are not distinguished.

## 5. Tests
- `tests/backend/planner-v2-date-pass.test.cjs` (6 tests) covers:
  - the store reader's bounds and filters;
  - fare-book source, direction and precedence;
  - calibration inheritance;
  - off by default with unchanged fare-map reads;
  - the European read order and cap;
  - date-pass intercity legs in V2's trips.
- `npm test`: 110 commands pass; `npm run test:repo` passes.

## 6. Not in this change
- No deployment.
- No setting change.
- No new collection; the collector's production configuration is unchanged.
- Enabling it needs:
  1. owner approval;
  2. a release with `PLANNER_V2_DATE_PASS=on` for the team account;
  3. a controlled validation like V47's.

## 7. V48 review (4 December 2026)
Measured read-only against production data. No provider request; the feature stays off.

**Read allowance:** 24 partition Queries per search, one page each, at most 250 items.
- **Measured cost:** **119.5 read units per search** in total, for the 24 Lisbon, Málaga, Porto, Barcelona, Madrid and Paris partitions for December–March (`ReturnConsumedCapacity`).
  - Per partition: 1.5 (Porto, March) to 11.5 (Barcelona, December).
  - That is about 1 MB read per search.
- **Price:** the table is on-demand, so this is a few thousandths of a cent per search. The fare-map reads are unchanged (same cities, same partitions).

**Truncation:**
- Only Paris for December is cut: 316 routes, 250 read. The 66 routes alphabetically last are not read, and the cut is logged (`truncated`).
- Every other partition is under 250, the largest being 231.
- The limit stays at 250. Raising it to 400 would cost about 3 more read units for that one partition. That is an option for activation, not needed for the European cities read first.

**Freshness:** the reader drops rows that are:
- observed more than 7 days ago;
- observed in the future;
- past their TTL;
- for a date before today.

The collector writes a 7-day TTL, so the two agree. This is the planner's rule. A benchmark that needs 72-hour evidence (Codex GV-003) must filter by `observedAt` itself. Example: the Lisbon→Porto 18 January row is fresh for planning but 76 h old at the benchmark cutoff.

**Calibration:**
- **Matched pairs:** 30 date-pass cells (26 routes) for the same directed route and date as an Ignav live result in the 4 December live cache.
- **Live ÷ date pass:** median 1.21 with the cheapest itinerary, and 1.30 under the flight-quality rule (GV-REC-V2-V48). The geometric mean is 1.46 with a log standard deviation of 0.53. 22 of 28 pairs are at or below 1.89.
- **Conclusion:** the inherited 1.89 ratio is conservative for these intercity legs, so plans are not optimistic. The sample is too small to fit a separate ratio. Keep inheritance and fit `travelpayouts-date-pass` separately once the flight-price memory holds enough observations.

**Affordability slots:** in the replay, the incumbent affordable single-city trips stay in the first verification round.

| Budget | With the date pass |
|---|---|
| C$2,500 | Mexico City is second (3 of 20 sends). |
| C$3,000 | Fort Lauderdale is second and Mexico City third. All four ordered trips fit in 18 of 20 sends: Porto>Madrid>Lisbon 7, Fort Lauderdale 3, Mexico City 3, Porto>Barcelona 5. |

The date pass changes which multi-city trip leads; it does not take a confident affordable trip's slot.

**Flight selection:**
- Date-pass legs carry stops and duration. In the replay, all 16 are nonstop.
- With the V48 flight-quality rule, the live check of such a leg selects an acceptable itinerary, normally the nonstop. Plan and live price now describe the same kind of flight.
- In V47 the plan used a calendar cell (at most one stop, connection length unknown) and the live check took a 16 h 45 min connection.
- The date pass does not by itself change the live choice; the rule does.

**Activation:** keep `PLANNER_V2_DATE_PASS` unset until a controlled validation is approved. Run that validation with the flight-quality rule in the same release, so the multi-city trips it adds are checked with the quality rule.
