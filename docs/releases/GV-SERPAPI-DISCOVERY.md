# GV-SERPAPI-DISCOVERY: SerpApi Explore and Google Flights Deals as discovery sources

**Status:**
- Offline, and off by default.
- No live SerpApi request has been made by this work; the provider research phase is closed.
- Before launch, SerpApi must confirm in writing that we may use its data for planning, storage and display (docs/releases/GV-SERPAPI-V2-INTEGRATION.md, section 4; research on branch gv-provider-serpapi). Switching it on also needs owner approval.

## What it does
- Explore and Deals add **estimated** candidate fares to the fare-map optimizer's reads.
- They improve **discovery only**:
  - Every leg of a shown trip is still priced live by Ignav, and every stay by Nuitée, exactly as today.
  - Trips are ranked by the optimizer on complete vacation value within budget.
  - An Explore or Deals price is never shown as a verified trip price.
- **Unchanged:** Travelpayouts (fare map), Ignav and Nuitée.

## Flags (all off by default)
| Setting | Effect |
|---|---|
| `SERPAPI_EXPLORE=on` | The client may call `google_travel_explore` |
| `SERPAPI_DEALS=on` | The client may call `google_flights_deals` |
| `SERPAPI_DISCOVERY=on` | Search-time discovery feeds the optimizer (needs one of the two above) |
| `SERPAPI_EXPLORE_ORIGINS`, `SERPAPI_DEALS_ORIGINS` | Supported origin airports (default `YYZ`) |
| `SERPAPI_EXPLORE_REGIONS` | Regions (default: the 3 measured: europe, asia, north-america) |
| `SERPAPI_EXPLORE_MAX_REGIONS` | Default 3 |
| `SERPAPI_DISCOVERY_DEADLINE_MS` | Default 5,000 (max 8,000) |
| `SERPAPI_TIMEOUT_MS` | Default 5,000 |
| `SERPAPI_DISCOVERY_EXCLUDED_COUNTRIES` | Default Russia, Belarus, North Korea |
| `SERPAPI_QUOTA_*` | Spending guard (GV-PROVIDER-SPEND-GUARD) |

## Components
- **`providers/flights/serpapi/serpapi-client.js`:**
  - **Before each request:** the engine's flag, then the spending guard.
  - **Requests:** canonical sorted parameters, so SerpApi's free one-hour cache is shared. Identical concurrent requests are coalesced into one. Each request has a timeout.
  - **Failures:** a circuit breaker skips SerpApi for 60 s after 3 failures. A failure returns an empty result and never fails the search.
  - **Privacy:** the key comes from `SERPAPI_API_KEY` (or an injected `getKey`) and never appears in logs or results. Responses are not stored.
- **`serpapi-explore.js`:**
  - One region per request, using the documented ids.
  - It normalises the documented fields, drops unpriced and malformed rows, and filters ineligible countries.
  - It dedupes airports that appear under two names (the Fort Lauderdale/Miami case).
- **`serpapi-deals.js`:**
  - It normalises the 17 measured fields.
  - `average_price` and `discount_percentage` are kept only as `googleReported` metadata. A test proves they change no price or ranking.
- **`domain/discovery/provider-plan.js`:** `providerPlan(search, state)` is a pure function with table tests. It decides using:
  - origin support, and whether the dates are flexible or exact;
  - budget pruning by region floors (party fare units × floor must fit about 60% of the spendable budget);
  - expected incremental value (regions the fare map covers least come first);
  - quota near its cap, the kill switch, the circuit state and the time left (at least 4 s);
  - Surprise Me, which charges Deals to the `surprise` purpose.
- **`domain/discovery/serpapi-discovery.js`:**
  - It runs the plan in parallel under one deadline.
  - It turns each round trip into two estimated one-way optimizer rows, each half the per-passenger round-trip price. They are marked `estimateOnly`, with `source` set to `serpapi-explore` or `serpapi-deals`.
  - `rankSurprise` ranks Deals for Surprise Me on whole-trip affordability.
- **`fare-map-optimizer.js` changes:**
  - `options.discoveryRows` (a Map, or a Promise of a Map) is merged into partition reads. The airport key (`YYZ`) is mapped to the optimizer's home codes (`YTO`).
  - `fareValid` accepts discovery sources only when marked `estimateOnly`.
  - Leg evidence keeps the real source, with `sourceType: 'ESTIMATED'`.
  - Without the option, nothing changes.
- **`generated-tour.js`:** when `SERPAPI_DISCOVERY` is on, it starts discovery alongside the search and adds `diagnostics.serpapiDiscovery` (plan and stats).

## Decisions
- **One adult, USD, canonical requests.** Explore prices are measured party totals, so a one-adult price is a per-passenger estimate. It is multiplied by the party's fare units, like any cached fare (`price-basis.js`). This maximises SerpApi cache sharing across customers.
- **Deals price basis.** It is undocumented; with one adult requested, it is per passenger by construction.
- **Round-trip split.** Explore and Deals give round trips, but the optimizer plans one-way legs. Half each way is an estimate, and only Ignav's live legs decide.
- **Eligibility.** Explore's country filter applies first. The optimizer then plans only eligible registry destinations, as today.

## Tests (`tests/backend/serpapi-discovery.test.cjs`, 11, synthetic bodies only)
- **Client:** flags; guard first; canonical parameters and no key in results; coalescing; per-search cap; errors, timeout and breaker; no key; network failure.
- **Adapters:** Explore (Russia/Belarus filtered, FLL dedupe, malformed rows dropped); Deals (17 fields; discount invariance).
- **providerPlan:** the decision table, plus budget pruning for C$700 from Toronto, families and larger budgets.
- **Discovery:**
  - `collect`: rows, the half split, eligibility, party estimate (4.1 fare units), never verified, failures add nothing.
  - `forQuery`: never throws.
  - Surprise Me: unaffected by the discount.
- **Optimizer integration:** discovery rows are planned and the legs stay `ESTIMATED` and need verification. Unmarked rows are rejected. A failed discovery leaves results identical to today.

## Before launch (each step needs owner approval)
1. SerpApi's written permission for planning use.
2. Spending guard settings and stop row (GV-PROVIDER-SPEND-GUARD).
3. A key in the Lambda configuration.
4. A shadow run for Toronto (plan 3.6), with `SERPAPI_DISCOVERY` off and the client measured separately.

## GV-DISCOVERY-NONBLOCKING (fix for the benchmark's latency risk)
The search never waits for SerpApi any more. The benchmark found Explore added about 4.5 s, because partition reads waited for the discovery promise.
- **Optimizer:**
  - A partition takes discovery rows only if they have **already arrived** when it is read.
  - Partitions read earlier are topped up at the next depth boundary (`lateDiscovery`), so return and intercity rows still count.
  - Origin partitions missed at depth 0 are reported as `diagnostics.discoveryMissedFirstDepth`.
  - `options.discoveryWaitMs` (default 0) allows a bounded wait at depth 0, never past the search deadline minus 0.5 s.
- **Second pass** (`SERPAPI_DISCOVERY_SECOND_PASS=on`, off by default):
  - Applies when discovery arrived while the first search ran but after depth 0.
  - One more optimizer pass runs with the arrived rows. Its result is used only if its pool is not smaller (`diagnostics.discoverySecondPass`).
  - Nothing ever waits for discovery that has not arrived.
- **Selective usage** (`providerPlan`):
  - **Explore:** a region is called only if it is expected to add at least `SERPAPI_EXPLORE_MIN_NEW` (default 10) destinations. That is the region's typical 50 priced destinations minus what the fare map and calendar already cover within budget.
  - **Spend cap:** SerpApi spend per search is capped by `SERPAPI_MAX_USD_PER_SEARCH` (default US$0.05, which is 3 requests at US$0.015, one of them reserved for Deals when Deals is on).
  - **Deals:** skipped when the per-traveller flight share is below `SERPAPI_DEALS_MIN_USD` (default 400; the measured minimum deal was C$585).
- **Tests:**
  - A search with discovery that never arrives finishes immediately with the same result as without discovery.
  - A bounded wait includes rows that arrive in time.
  - Value and cost rules are covered.
