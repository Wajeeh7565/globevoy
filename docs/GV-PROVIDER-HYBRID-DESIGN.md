# GV-PROVIDER-HYBRID: hybrid recommendation architecture proposal

Revised 3 December 2026 after Trials A and B. This is design and research only:
- no production integration was written;
- no further provider request was made;
- production was not changed;
- nothing was bought.

**Status, 3 December (final):** the provider research phase is closed. The architecture is final and the selection tiers are in section 3a. Engineering proceeds now on everything that does not need live data from an unconfirmed source; the order and acceptance criteria are in `docs/GV-PROVIDER-IMPLEMENTATION-PLAN.md`.

Two things can still move a provider between tiers. Neither blocks the work that is ready to start:
1. the final targeted trial: Deals has been **measured** (one request, 3 December); Omio, Booking.com and Expedia are prepared but not run, and no further live request is planned. Trial B2 is designed but not run;
2. written commercial-use permissions (section 15). These gate **production use of a provider's data**, not building and testing its adapter against documented response shapes.

Labels used throughout:
- **[M]** measured by our trials;
- **[D]** documented by the provider;
- **[A]** assumption;
- **[H]** untested hypothesis.

Evidence: `docs/GV-PROVIDER-SERPAPI.md` (all trial results and the accommodation audit). Engine context (branch `gv-rec-week1`):
- `docs/recs-v2/GV_REC_WEEK1.md`;
- `docs/recs-v2/GV_REC_V2_STRATEGY.md`;
- the code under `backend/services`.

**Relation to the 2 December Final Recommendation System Proposal** (`docs/recs-v2/GV_REC_V2_STRATEGY.md`): this design adds a provider layer to that proposal and keeps it whole. It preserves:
- the V2 planner (GV-REC-V2-012, a DP with dominance, concave stays, chance constraint and MMR);
- joint itinerary optimisation;
- Ignav calendars (V2-010) and price calibration (V2-011);
- the verification planner (V2-013);
- stopovers (V2-021);
- Bradley–Terry value learning from pairwise labels (V2-025).

Explore, Deals, Omio and the stay references are only new inputs to those components: candidates, priors, legs and fallback evidence. Where the two documents differ, the 2 December proposal decides the engine's design, and this document decides which provider feeds it.

## 1. Summary

**GlobeVoy stays the optimizer.** Providers supply candidates, prices and verification; they never choose the trip. Each provider plugs into one of the engine's three existing stages:

```
customer search (origin, total budget, party, dates window, preferences)
 │
 ├─ 1. CANDIDATES  which destinations and legs are worth planning
 │     fare map + opportunity catalogue (Travelpayouts, stored, free)         [existing]
 │     SerpApi Explore, regions the budget can reach, in parallel             [launch candidate]
 │     Google Flights Deals: worldwide supplementary candidates + "Surprise me" [measured; optional]
 │
 ├─ 2. JOINT PLANNING  destinations × dates × nights × transport mode × stay tier, within the budget
 │     fare-map-optimizer today → V2 dynamic programme over (city, day)        [existing → V2]
 │     inputs: flight prices with per-source learned ratios; ground legs (Omio, V2);
 │             permitted hotel model with hotel / hostel-private / dorm tiers
 │
 └─ 3. VERIFICATION  live prices before a trip is shown (≤20 sends, ≤15 s)    [existing]
       flights: Ignav live + layover rule (15-min shared cache)
       stays:   Nuitée live, private rooms; hostel preference
       fallbacks (labelled, never counted as verified): Google Hotels or Booking.com stay
                 reference + partner link; Google Flights price evidence
```

**What changed after the trials:**
- Explore covers the world with about 4 regional requests per origin [M]. Its prices are party totals [M].
- Google Flights matched Ignav exactly on 6 of 8 itineraries and on the cheapest price [M], so it is not needed for verification.
- The accommodation price question is open because the comparison wasn't like for like [M]. Booking.com is the only engine with room-level data [D].

## 2. Current engine (inspected)

| Stage | Components | Keep? |
|---|---|---|
| Fare collection | `fare-map-full-pass.js`, `fare-map-ingest.js`, `fare-map-date-pass.js` (EC2, Travelpayouts, every 1–3 days), `fare-map-store.js` (DynamoDB) | Yes |
| Candidates | `opportunities/opportunity-candidate-source.js` (catalogue chooses destination groups, same contract as the optimizer) | Yes, and it is **the pattern** for an Explore source |
| Planning | `fare-map/fare-map-optimizer.js` (beam search, 90% gate, roles), `tours/generated-tour.js` (orchestration, pool loop) | Yes; V2 replaces the beam with a DP |
| Memories | `live-fares/flight-price-memory.js` (live ÷ planned, 1.89× for Travelpayouts), `hotel-price-memory.js` | Flight memory yes (add a source field); hotel memory needs a Nuitée compliance review |
| Verification | `live-fares/verification-session.js` (20 sends, 15 s), `ignav-live-fares.js` + `ignav-fare-cache.js` + `flight-quality-rule.js`, `nuitee-live-stays.js` (private-room classifier, White Label) | Yes |
| Cost control | `providers/flights/ignav/ignav-quota.js` (ledger, caps, stop row, purpose caps) | Yes, generalised; still not configured in production |
| Links and revenue | `providers/links/partner-links.js`, Agoda, Stay22 | Yes |
| Retry scope | `opportunities/verification-failure-scope.js` | Yes |

## 3. Provider selection matrix (provisional)

| Provider | Proposed role | Measured | Coverage | Latency | Cost | Books? | Revenue | Permissions (section 15) | Decision |
|---|---|---|---|---|---|---|---|---|---|
| **Travelpayouts** | Free base layer for every origin; affiliate flight links | In production | ~1,000 destinations per origin-month [M, existing] | Offline | Free | No | Aviasales commission [D] | Stored today; terms to confirm (V2-005) | **Keep** |
| **SerpApi Explore** | Live discovery for the top origins, one request per reachable region | Europe 53, Asia 44, North America weekend 57 priced destinations; party totals [M] | Worldwide in 4–7 regional requests [M/A] | 2.6–6.5 s [M] | US$0.010–0.025 per request; SerpApi cache free | No | None | Storage, optimisation, display unconfirmed | **Launch candidate**, live only, after SerpApi's answer |
| **Google Flights Deals** | Supplementary worldwide discovery; "Surprise me" | 30 deals, 22 countries, 5 continents in one request; median C$850; 7 of 30 two-stop [M] | Worldwide from one origin, a curated sample of about 30 [M] | **0.94 s** [M] | Same; one canonical request per origin-hour shares the cache | No | None | Same as SerpApi | **Optional after launch** |
| **Ignav** | Calendars (V2-010), live verification, booking links | Matched Google on 6 of 8 itineraries and the cheapest price [M] | Global airlines | 3.3 s [M] | US$0.002 per request | Links | None | Storage permitted in writing [C] | **Keep (core)** |
| **SerpApi Google Flights** | Price insight labels; audit sample | Same cheapest as Ignav; 61 days of history [M] | Global | 2.9 s [M]; Booking Options 7 s | Same | No (redirects) | None | Display unconfirmed | **Defer** to V2 (labels), audit only |
| **Nuitée** | **Primary** live accommodation and booking | 171 in-segment properties in 3 cities; hostel types 203 and 264; few dorms [M] | Global | 5.9 s average, 11.4 s maximum [M] | Free within 5,000:1 search-to-book [D] | **Yes** (White Label) | Commission (margin) [D] | Live only; Price Index never stored or used [C, written] | **Keep (primary)** |
| **SerpApi Google Hotels** | Labelled fallback when Nuitée has no usable offer | 216 priced; 1.8 s; hostels priced per bed × guests [M] | Global | 1.8 s [M] | Same | No | None (link to Agoda or Stay22) | Unconfirmed | **Defer** until Trial B2 and permission |
| **Booking.com (SerpApi)** | Room-level reference; dorm vs private evidence | Not yet | Global | Unknown | Same | No (via SerpApi) | Affiliate programme exists [A, to confirm] | Underlying terms likely restrict scraping [A] | **Final trial for evaluation**; production route = official affiliate or partner API |
| **Expedia (SerpApi)** | Second price reference | Not yet | Global | Unknown | Same | No | Affiliate programme [A] | As Booking.com | Evaluate only |
| **Airbnb (SerpApi)** | Private rooms in homes | Not tested (dropped from the final trial, 3 December) | Global | Unknown | Same | No | None known [A] | Underlying terms [A] | **Not recommended** |
| **Omio (SerpApi)** | Train, bus and ferry legs in multi-city trips | Not yet | Europe mainly [A] | Unknown | Same | Link to Omio | Affiliate programme [A, to confirm] | Underlying terms [A] | **V2** (kept in the architecture) |

### 3a. Final selection tiers

| Tier | Providers | What it means |
|---|---|---|
| **Essential for soft launch** | Travelpayouts (fare map, affiliate links); Ignav (verification, calendars, quota-capped); Nuitée (primary live stays and booking, private rooms, Price Index off) | Already integrated; launch work is hardening, caps and compliance flags |
| **Optional after launch** (each behind its own flag and shadow test) | SerpApi Explore (live candidates for Toronto, then the top origins); Google Flights Deals (supplementary worldwide candidates and "Surprise me"); Nuitée hostel private-room preference | Adapters built now; switched on when SerpApi's or Nuitée's written answer allows the use |
| **Recommendation V2** | Omio (ground legs in the multi-city planner); Booking.com (room-level stay reference and dorm/private evidence; production through its official affiliate or partner API); Expedia Hotels (second stay reference); Google Hotels (labelled fallback after Trial B2); Google Flights price labels | Kept in the architecture; adapters and planner support built against documented shapes and synthetic fixtures; live use after evaluation permission and Trial B2 |
| **Not recommended** | Airbnb via SerpApi; any SerpApi Booking.com, Expedia or Omio data shown to customers or stored (use the official programmes); the Nuitée Price Index | No revenue route, terms risk, or prohibited in writing |

## 4. Joint itinerary optimization (single-city and multi-city)

GlobeVoy optimises the whole trip. Provider answers like "cheapest destination" or "best deal" are inputs, never final recommendations.

**Decision variables:**
- destination set and order;
- start date (within the customer's window);
- nights per city (within each city's minimum and maximum);
- transport mode per leg (flight; V2: train, bus, ferry);
- stay tier per city (hotel; optional hostel private room; solo-only dorm).

**Objective:** trip value, made up of:
- destination value (V2: learned city weights);
- diversity;
- flight quality (nonstop preference, layover rule);
- stay quality (rating);
- time efficiency.

**Constraint:** the expected total of flights, ground legs and stays fits 90% of the budget, with a probability margin for price uncertainty (V2 chance constraint). Every shown trip is then live-verified as a whole.

**Single-city trips (launch, existing optimizer):**
- Explore gives, per destination, a round-trip party total for specific dates [M]. Travelpayouts gives one-way fares by month and day.
- For each candidate destination and start date, the optimizer chooses nights n to maximise value subject to: flight(dates) × source ratio + stay(city, month, tier, n) ≤ 0.9 × budget.
- This is a joint choice. A cheaper flight date with a pricier hotel night, or one night fewer, is traded off directly.

**Multi-city trips (existing beam today; V2 DP):**
- First and last legs come from Explore or Travelpayouts. Inter-city legs come from the fare map, the Ignav calendar for shortlisted pairs and, in V2, Omio ground legs.
- The V2 DP runs over (city, day) states. Transitions are the cheapest acceptable leg on each day by any mode. Stays are concave in nights; dominance pruning keeps it fast.
- Explore anchors (cheap first legs) seed the DP's first layer. The fare map supplies the onward legs; Explore cannot price those.
- Stopovers (V2-021) are DP transitions with a stay in the hub.

**Verification jointly:** a trip is shown as "fits your budget" only when all its flights (Ignav) and stays (Nuitée) are live and the total fits. The V2 verification planner (V2-013) chooses which trips to verify by p(pass) × value per send. Fallback evidence never turns a trip into "verified".

## 5. Worldwide coverage and dynamic provider selection

**Coverage:**
1. Travelpayouts covers every origin (free).
2. Explore covers the origins that carry most searches (Toronto first, then the five Canadian origins of V2-024).
3. Explore requests one region per call. Accepted so far: Europe `/m/02j9z`, Asia `/m/0j0k`, North America `/m/059g4` [M]. To test: South America `/m/06n3y`, Africa `/m/0dg3n1`, Oceania `/m/05nrg`, Caribbean `/m/0261m` [A].
4. `departure_id` accepts several airports, so one request can cover a metro area [D].
5. The entry-eligibility rules filter the output: Russia made up 28 of 178 European and Asian destinations [M].

**Dynamic provider selection.** A pure function `providerPlan(search, state)` decides at the start of each search which providers to call. It is logged with the search and unit-testable.

| Input | Effect |
|---|---|
| Origin | Explore only for supported origins; others use the fare map only |
| Budget | Regions whose floor round trip (stored Travelpayouts minimum × learned ratio, party total) exceeds about 60% of spendable are skipped. At C$700 from Toronto: North America, plus the Caribbean if within reach |
| Trip length | Weekend vs 1-week Explore request |
| Party | Dorm tier only for one adult who chose it; Explore with the real party (prices are party totals) |
| Region of the legs | Omio only for legs inside its coverage (V2) |
| Quota state | Skip optional providers when a daily or purpose cap is near |
| Provider health | Circuit breaker after repeated errors |
| Time left | No fallback with less than 4 s of the deadline left |

## 6. Request deduplication and permitted caching

| Provider | Within a search | Across searches | Stored by GlobeVoy |
|---|---|---|---|
| Travelpayouts | One Query per origin-month | Fare map (1–3 days) | Yes (existing) |
| SerpApi (all engines) | Identical requests share one promise | **SerpApi's own cache: identical requests within 1 hour are free and not counted** [D]. Canonical parameters per market and party maximise hits. Nothing stored on our side | **No**, until SerpApi confirms |
| Ignav | Shared fetch per route-date | `ignav-fare-cache.js`, 15 minutes with a lease (Ignav allows 30 minutes [D]) | Yes (written) |
| Nuitée | `rateCache` per search | **None** | **No** amounts; pass or fail only |

**Party size splits the Explore cache:** prices are party totals, and Explore picks different dates per party (only 4 of 51 destinations kept the same dates) [M]. Two options:
- **Party-specific requests:** accurate; the cache splits by party size. 1 and 2 adults cover most searches [A].
- **1-adult request × party size as the planning prior:** about ±5% on the same dates [M], but the dates may differ for larger parties. Every shown trip is Ignav-verified with the real party anyway.

**Recommendation:** use the 1-adult request for planning priors (maximum cache reuse), and Ignav for the real party.

**Cross-source dedupe:**
- merge candidates by registry city id;
- deduplicate Explore destinations by airport (Miami and Fort Lauderdale are both FLL) [M];
- keep week 1's route dedupe in the verification queue;
- send no fallback twice for the same leg or stay.

## 7. Parallel requests, latency and failure recovery

Today: p95 about 16 s. V2 target: first card within 4 s (progressive delivery, V2-022), all checks within 15 s.

| Step | Measured | Plan |
|---|---|---|
| Explore, per region | 2.6–6.5 s | All regions in parallel with the fare-map reads; 5 s deadline. Late regions warm SerpApi's cache for the next search in the hour |
| Optimizer | about 1–3 s | Starts on fare-map candidates; Explore candidates merge in, or arrive in a second batch (V2-022) |
| Ignav leg | 3.3 s | Parallel; shared cache |
| Nuitée stay | 5.9 s average, **11.4 s maximum** | Parallel; request only the stays of trips likely to pass (V2-013); Nuitée `timeout` set below the session deadline |
| Fallback stay or flight evidence | 1.8–2.9 s | Only with at least 4 s left |

**Failure recovery:**

| Failure | Recovery | Customer sees |
|---|---|---|
| Explore error, timeout or quota stop | Fare map and catalogue only (today's path) | Nothing different |
| Ignav has no fare within the layover rule | Next date from the Ignav calendar or date rows; then (V2) Google Flights evidence | A verified trip, or (V2, if allowed) a labelled "not verified" price |
| Ignav timeout | One retry inside the deadline; route marked transient | Other trips |
| Nuitée has no usable private offer | (Deferred) Google Hotels or Booking.com reference with an Agoda or Stay22 link | "Hotel price not confirmed", labelled |
| Nuitée timeout or error | No fallback for transient errors; route transient | Other trips |
| A provider's error rate above a threshold | Circuit breaker, 5 minutes | Nothing different |
| Quota or spending cap reached | Optional providers off for the period | Nothing different |

## 8. Flight quality and budget accuracy

**Flight quality:**
- The week 1 layover rule applies to every flight source: direct preferred within 15%, connections under 4 h, 4–24 h rejected, 24 h+ flagged as stopovers.
- Nonstop options are rare to Europe (7 of 53) and Asia (1 of 44) from Toronto [M], so the rule will often pick 1-stop itineraries. That is expected.
- Explore's `number_of_stops` and `flight_duration` drop poor anchors early: more than 1 stop, or more than 1.5× the region's direct duration [H].
- Booking Options exposes `separate_tickets`. Never assume a separate-ticket itinerary is protected.

**Budget accuracy:**
- Prices are party totals for Explore [M], Ignav [D] and Omio [D]. Hotels are per room: Nuitée per requested occupancy; Google Hotels per bed for hostels [M].
- **Every price in planning must be normalised to "party total for the stay or leg" before it reaches the optimizer.** A unit field (per person, per bed, per room, party) on every quote is mandatory.
- Ignav and Google agreed exactly on 6 itineraries [M]: Ignav's live prices are market prices, and the 1.89× gap is a Travelpayouts cache effect.
- Each source gets its own learned ratio in `flight-price-memory.js` (Explore's ratio is measured once Explore is in shadow mode).
- Taxes and fees: Nuitée lists fees paid at the property, which must be added in their own currency, converted [M: 40–83% of Lisbon offers]. Booking.com shows taxes separately [D]. Google's coverage of city taxes is unknown.

## 9. Low budgets, diversity, hidden gems and hostels

**Low budgets** (C$700–1,000 is empty today because of planning margins: hotels × 1.3, returns × 1.3 or 1.5 when mirrored):
1. **Real round-trip prices replace padded mirrored returns.** Explore gives the actual round-trip total (for example Winnipeg C$193, Halifax C$202 for a weekend) [M], so the return margin can drop for those candidates (per-source ratio) [H].
2. **Weekend Explore** gives 2–3 night options [M]. It combines with week 1's short-trip setting.
3. **Hostel tiers** (opt-in) lower the stay cost.
4. **Ground transport** (Omio, V2) for nearby second cities [H].

**Diversity and hidden gems:**
- Explore surfaces lesser-known places with prices (Egilsstaðir, Charlottetown, Tbilisi, Kazan) [M].
- **Hidden-gem score** = value for money × (1 − popularity), using registry popularity and GlobeVoy's own search analytics [H].
- Diversity across countries and regions through MMR (V2) and week 1's stable seed and route dedupe.
- **Deals** [M] add destinations Explore's regional requests miss: only 5 of 18 European deal airports were among Explore's 53 priced European airports, and Deals reached Africa, the Maldives and Australia in one request. Deal destinations enter the **same candidate pipeline** as Explore and the fare map. They are planned with hotels within the budget and ranked on total trip value and affordability like any other candidate. They also feed "Surprise me".
- **The reported discount is never a ranking signal and never presented as savings.** `average_price` is Google's own undocumented reference. GlobeVoy verifies every price live and ranks on the whole trip's fit to the budget. At most, a sourced label may be shown ("Google Flights reports this fare is below its usual price"), only with SerpApi's display permission.

**Hostel preference:**

| Choice | Who | Nuitée | Fallback reference | Status |
|---|---|---|---|---|
| Hotel (default) | Everyone | Today's rules | — | Existing |
| Well-rated hostel, private room | Any party | `hotelTypeIds` [203, 264] + rating; keep rooms the classifier confirms as private | Booking.com room-level (bunk or private) | **Launch candidate**: Nuitée had 7–14 private-room hostels per city [M] |
| Hostel dorm bed | Solo travellers who explicitly choose it | Same filter; keep rooms classified as shared | Booking.com | **V2**: Nuitée had 0–3 dorm properties per city [M] |

## 10. Monthly API costs

**Launch configuration** (no Omio; fallbacks deferred):
- **Explore:** 1.5 regions per search after budget pruning, 1-adult canonical requests. SerpApi cache hit rate rises with volume [A]: 0% at 100 searches, 20% at 500, 35% at 1,000, 60% at 5,000, 70% at 10,000.
- **Deals:** one canonical request per origin shared through SerpApi's one-hour cache, budgeted at 0.05 per search (at most 24 per origin a day) [M: 1 request gives 30 deals].
- **Ignav:** 5 live requests per search, 20% cache hits, US$0.002 each. Plus calendars: about 3,500 requests a month for Toronto; 5 origins at 5,000 searches; 10 origins at 10,000.
- **Nuitée:** about 4 rate searches per search, free within 5,000:1.

| Searches a month | SerpApi requests | SerpApi plan | Ignav | **Launch total** | **V2 total** (adds 0.2 Omio + 0.15 stay fallback + 0.05 flight labels per search) |
|---|---|---|---|---|---|
| 100 | 155 | Free | about US$8 | **about US$8** | about US$8 (195 requests, Free) |
| 500 | 625 | Starter US$25 | about US$11 | **about US$36** | about US$36 (825, Starter) |
| 1,000 | 1,025 | Developer US$75 (or Starter US$25 with tighter pruning) | about US$15 | **US$40–90** | about US$90 (1,425, Developer) |
| 5,000 | 3,250 | Developer US$75 | about US$75 | **about US$150** | about US$225 (5,250, Production US$150) |
| 10,000 | 5,000 | Developer US$75 at the limit, or Production US$150 | about US$150 | **US$225–300** | about US$300 (9,000, Production) |

Notes:
- **Stored Explore results** (only with SerpApi's written permission) cost about 22 requests per origin a month regardless of searches. That makes SerpApi about US$25–75 at every volume above 1,000.
- **Nuitée stays free only if bookings keep up:** about 1 booking per 1,250 searches (8 a month at 10,000). Track it monthly.
- **The Nuitée Price Index is not used:** US$0.05 a request [D], and it may not be stored or used for estimates [C].
- **Travelpayouts is free.**

## 11. Quota protection and hard spending limits

- **One guard for every paid provider.** Generalise `ignav-quota.js` into `providers/shared/provider-quota.js` with a prefix per provider (Ignav's keys, behaviour and fingerprint unchanged).
- **Hard caps:** billing period, day, hour and search.
- **Purpose caps:** explore, deals, flights, hotels, omio; for Ignav, calendar and booking-link.
- **Warnings** at 50, 80 and 95%.
- **Stop rows as kill switches:** `SERPAPISTOP#<account>`, `IGNAVSTOP#<account>`.
- **Fail closed:** the feature switches off and the search continues on today's path.

| Control | SerpApi (Starter example) | Ignav (week 1 proposal) |
|---|---|---|
| Period cap | 900 (90% of plan) | 10,000 |
| Daily | 45 | 670 |
| Hourly | 150 (plan limit 200) | — |
| Per search | 3 | Verification session (20 sends overall) |

Further rules:
- **Count only what is charged:** successful, non-cached searches. If cached responses can't be identified, count every success.
- **Reconcile daily** with SerpApi's account usage.
- **Ignav's cap must be configured in production first;** it still isn't.

## 12. Integration with the ML recommendation strategy (V2)

| V2 element | Provider data it may use | Not allowed or not yet allowed |
|---|---|---|
| City value weights (Bradley–Terry from about 300 pairwise labels) | GlobeVoy's own labels and registry data | — |
| Calibration models (live ÷ planned per source) | Ignav live prices (storage permitted) against Travelpayouts and Explore priors | Explore values may not be stored for training until SerpApi permits; the ratio itself is derived (see section 15) |
| Hotel prior (V2-020) | Permitted model: own regional figures, Inside Airbnb, Eurostat, Ignav seasonality | **Never Nuitée prices or the Price Index**; SerpApi hotel data only with permission |
| Verification planner p(pass) | Pass or fail outcomes per source and reason (no supplier amounts) | Nuitée amounts |
| Ranking and bandits (V2-030) | Impressions, clicks, bookings (own analytics, consented) | — |

Every stored feature carries a provenance and permission tag, so a feature built from unpermitted data can't enter training.

## 13. Fit with week 1 and V2

| Plan item | Hybrid design |
|---|---|
| Week 1 flags (layover rule, stable results, route dedupe, short trips, purpose caps, member fill) | Unchanged and enabled first; the purpose caps become the template for SerpApi |
| V2-005 business permissions | Add SerpApi (all engines), Omio, Booking.com, Expedia affiliate terms, Nuitée derived comparisons and hostel display |
| V2-010 Ignav calendar collector | Only for routes Explore and the fare map shortlist |
| V2-011 calibration | Add Explore as a source |
| V2-012 DP planner | Explore anchors; multi-mode transitions (Omio); stay tiers |
| V2-013 verification planner | Fallbacks priced as sends; p(pass) by source |
| V2-020 hotel prior | Permitted model plus hostel tiers |
| V2-021 stopovers | Unchanged |
| V2-022 progressive delivery | Explore candidates in the second batch; labelled fallback evidence depends on this decision |
| V2-023 shadow mode | Every new provider runs in shadow first (calls made, counts logged, nothing shown) |

## 14. Reuse, modify, replace

| Component | Decision | Change |
|---|---|---|
| `ignav.js`, `ignav-live-fares.js`, `ignav-fare-cache.js`, `flight-quality-rule.js`, `verification-session.js` | **Reuse** | Register new send types (`serpapi-*`, `omio`) in the session |
| Fare collector, fare store, opportunity catalogue | **Reuse** | Add a per-region floor read for budget pruning |
| `opportunity-candidate-source.js` | **Reuse as pattern** | New `domain/discovery/explore-candidate-source.js` with the same contract |
| `fare-map-optimizer.js` | **Modify (small)** | Priors with source and unit fields; stay tiers |
| `generated-tour.js` | **Modify (small)** | `providerPlan`; parallel Explore; fallback hooks |
| `nuitee-live-stays.js` | **Modify** | `stayStyle` (hostel types 203/264; dorm for solo opt-in); fees paid at the property in any currency, converted |
| `ignav-quota.js` | **Generalise** | `provider-quota.js` |
| `flight-price-memory.js` | **Modify** | `source` field |
| `flight-provider-router-683c.js` | **Modify** | SerpApi flight evidence adapter (evidence only) |
| `partner-links.js`, Agoda, Stay22 | **Reuse** | Fallback stay links |
| New adapters | **New** | `providers/flights/serpapi/` (client, Explore, Deals, Flights), `providers/ground/omio/` (V2), `providers/stays/reference/` (Google Hotels or Booking.com, V2) |
| `ops/serpapi/*` and `flight-match.mjs` | **Reuse** | Parsing and matching logic become adapter code and tests (synthetic fixtures only) |
| Price Index planning path | **Replace** | Permitted hotel model; switch `PRICE_INDEX_*` off |
| Hotel price memory from Nuitée outcomes | **Review** | Confirm with Nuitée whether learned ratios count as "use in estimates" |
| The V1 beam | **Replace in V2** | DP planner (V2-012), after shadow comparison |

## 15. Supplier compliance

Status codes:
- **C** confirmed in writing or by the provider's own terms;
- **D** documented capability, permission not addressed;
- **A** assumption;
- **U** unresolved;
- **P** prohibited.

| Provider | Display to customers | Store | Use in optimisation | ML training | Affiliate or revenue |
|---|---|---|---|---|---|
| Travelpayouts | C (affiliate links) | A (collector stores cached fares; confirm, V2-005) | A | U | C (Aviasales commission) |
| Ignav | C | **C (written)**; reuse within 30 min [D] | C | U (ask) | None (links not affiliate) |
| Nuitée live rates | C (White Label; not below the suggested selling price on public pages [D]) | **U, treat as P**: terms for live rates not reviewed | Live per search only | **P** (treat as) | C (margin commission) |
| Nuitée Price Index | — | **P (written)** | **P (written)** | **P** | — |
| Nuitée-derived comparisons (our Trial B percentages) | **Do not publish** | **U, treat as P**: kept local only, recommended for deletion unless confirmed | P (treat as) | P | — |
| SerpApi (any engine) | U | U | U | U | None |
| Google (data behind SerpApi) | Google's terms forbid automated access [D]; litigation with SerpApi ongoing | — | — | — | — |
| SerpApi Legal US Shield | Production plan and above, up to US$2 million, US courts, lawful use only [D]; **coverage of non-Google engines U** | | | | |
| Booking.com, Expedia, Airbnb, Omio data via SerpApi | U (underlying terms likely restrict automated collection [A]) | U | U | U | Official affiliate or partner programmes exist for Booking.com, Expedia and Omio [A, confirm]; Airbnb none known [A] |

**Rules that follow:**
1. Nothing from SerpApi is stored, shown, or used in planning in production until SerpApi answers in writing. A live candidate-only use of Explore is the lowest-risk use and is still to be confirmed.
2. Nuitée data is never kept or used outside the live search that fetched it. Trial B's derived percentages stay local and unpublished.
3. For Booking.com, Expedia and Omio, prefer their official affiliate or partner APIs for anything shown or stored. Use SerpApi only for internal evaluation.
4. Switch `PRICE_INDEX_STORAGE` and `PRICE_INDEX_PLANNING` off in production (outstanding).

**Questions to send:**
- **SerpApi:** storage (and for how long), display, optimisation, ML, Legal Shield scope by engine.
- **Nuitée:** retention of derived comparisons and learned ratios, hostel and dorm display, live-rate storage terms.
- **Travelpayouts:** stored cached fares, ML.
- **Booking.com, Expedia, Omio:** affiliate or partner API terms for room-level data and links.

## 16. Launch versus Recommendation V2, and the roadmap

**Include at launch** (current engine, small changes, flags off until approved):

| Item | Why now | Condition |
|---|---|---|
| Week 1 flags, one by one | Built and tested | Owner approval per flag |
| Ignav spending cap; Nuitée Price Index flags off | Cost and compliance | Owner approval |
| Explore as a live candidate source for Toronto, shadow first | Biggest discovery gain [M]; no storage needed | SerpApi's written OK for live planning use |
| Hostel private-room preference on Nuitée | Nuitée coverage exists [M]; classifier exists | Nuitée OK on display |
| Provider-neutral quota guard | Required before any SerpApi production call | — |

**Defer to V2:**

| Item | Why later |
|---|---|
| DP planner with multi-mode legs (Omio) and stay tiers | Needs the calendar collector and the DP prototype |
| Dorm beds | Thin Nuitée dorm inventory [M] |
| Hotel fallback (Google Hotels or Booking.com) | Trial B2 must show its value; display permission |
| Google Flights price labels | Display permission; low marginal value next to Ignav [M] |
| Stored Explore refresh | Only with SerpApi's written permission |

**Not recommended:** Airbnb via SerpApi (no revenue route, terms risk). SerpApi Booking.com, Expedia or Omio for customer-facing data (use official programmes instead).

**Roadmap** (the task-level sequence, dependencies and acceptance criteria are in `docs/GV-PROVIDER-IMPLEMENTATION-PLAN.md`):

| Phase | Content | Exit criterion |
|---|---|---|
| 0. Decide (now) | Send permission questions (in parallel; engineering does not wait); switch Price Index flags off; Ignav cap; week 1 flags. Research closed (Deals measured) | Roles confirmed |
| 1. Foundations | `provider-quota.js`; SerpApi client (Secrets Manager key, canonical parameters, coalescing, 5 s timeout, circuit breaker); unit fields on every quote; `providerPlan` | Tests pass; no change with flags off |
| 2. Explore and Deals discovery (shadow → limited) | Explore and Deals candidate sources, region pruning, eligibility filter, airport dedupe, per-source ratio | Shadow: more distinct verified trips per search, p95 unchanged, within caps |
| 3. Hostel preference | `stayStyle` private rooms on Nuitée; fees paid at the property in any currency | Classified offers; no budget violations |
| 4. V2 planner | Calendar collector; DP; verification planner; progressive delivery; stopovers | V2 harness metrics |
| 5. V2 extensions | Omio legs; hotel fallback; dorms; price labels; stored Explore (if permitted) | Each behind its own flag and shadow test |

## 17. Open questions and hypotheses

| Item | Type | Settled by |
|---|---|---|
| Explore worldwide coverage with the remaining region ids | [A] | One request each, later |
| Hidden-gem scoring improves engagement | [H] | V2 analytics |
| Real round-trip prices open C$700–1,000 trips | [H] | Offline harness with Explore priors (synthetic, from shadow counts) |
| Google Hotels or Booking.com cheaper than Nuitée for equivalent rooms | Open | Trial B2 |
| Deals return worldwide deals from one request | **Settled [M]**: 30 deals, 22 countries, 5 continents | Final trial request 1 (3 December) |
| Deals prices are party totals | [A] (Explore is [M]) | Shadow mode with the real party; Ignav re-verification |
| Deals destinations verify at the shown price | [H] | Shadow mode: Ignav pass rate for Deals candidates |
| Omio's price basis and coverage outside Europe | [D] party total / [A] coverage | Final trial requests 2–4 |
| Cache hit rates by volume | [A] | Shadow mode logs |
