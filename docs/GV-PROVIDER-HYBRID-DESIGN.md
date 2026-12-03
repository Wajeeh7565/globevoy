# GV-PROVIDER-HYBRID (Phase 3): combining SerpApi, Ignav, Nuitée and Travelpayouts

Prepared 3 December 2026. Design and research only:
- no code was written for it;
- no provider request was made;
- production was not changed;
- nothing was bought.

**Every provider role here is provisional** until two things are in:
1. the measured results of Trial A (flights) and Trial B (accommodation), from `docs/GV-PROVIDER-SERPAPI.md`;
2. written confirmation of commercial use from SerpApi (storage, planning, display) and Nuitée (live comparison, hostel preference).

Builds on:
- `docs/GV-PROVIDER-SERPAPI.md` (first-trial results, regional Explore, Nuitée hostel support, Nuitée-primary / SerpApi-fallback roles);
- `docs/recs-v2/GV_REC_WEEK1.md` and `docs/recs-v2/GV_REC_V2_STRATEGY.md` (branch `gv-rec-week1`).

## 1. Summary

GlobeVoy does not need a new engine. The current one already separates three stages, and each provider slots into one of them:

| Stage | Today | Hybrid design |
|---|---|---|
| **Candidates** (which destinations to plan) | Travelpayouts fare map (EC2 collector every 1–3 days) and the opportunity catalogue (S3) | The same, **plus SerpApi Explore** as a second candidate source, live, through the existing candidate-source contract |
| **Planning** (build and price trips) | `fare-map-optimizer.js` beam search with cached fares, date rows, learned flight and hotel ratios, permitted hotel model | The same optimizer. Explore adds a round-trip price prior for single-city trips. The Ignav calendar (V2-010) replaces cached Travelpayouts dates for shortlisted routes |
| **Verification** (live prices before a trip is shown) | Ignav flights, Nuitée stays, 20 requests and 15 s per search (`verification-session.js`) | The same. **Fallbacks** are added: SerpApi Google Hotels when Nuitée has no usable offer, and SerpApi Google Flights as price evidence. Both are labelled, never counted as live-verified |

Ignav and Nuitée stay the only providers that verify and book. SerpApi widens discovery and backs them up. Travelpayouts stays the free worldwide base layer.

**Cost estimate:** about US$8 a month at 100 searches, US$36 at 500, and US$300 at 10,000 (section 10). This assumes live use with SerpApi's free one-hour cache. If SerpApi permits stored results, the 10,000-search case drops to about US$225.

```
customer search
  │
  ├─ candidates ─┬─ fare map + opportunity catalogue (Travelpayouts, stored, free)      [existing]
  │              └─ SerpApi Explore, regions the budget can reach, parallel, ≤5 s       [new, flag]
  │
  ├─ planning ──── fare-map-optimizer (beam; V2: DP) with Explore round-trip priors,
  │                Ignav calendar for shortlisted routes, permitted hotel model           [existing + priors]
  │
  └─ verification (≤20 sends, ≤15 s, verification-session.js)
       ├─ flights: Ignav live (15-min shared cache, layover rule)                        [existing]
       │           └─ no Ignav fare → SerpApi Google Flights evidence, labelled           [new, flag]
       └─ stays:   Nuitée live, private rooms; optional hostel preference                [existing + option]
                   └─ no usable Nuitée offer → SerpApi Google Hotels + Agoda/Stay22 link  [new, flag]
```

## 2. Current architecture (inspected, branch `gv-rec-week1`)

| Component | File(s) | What it does | Relevant facts |
|---|---|---|---|
| Fare collector | `domain/fare-map/fare-map-full-pass.js`, `fare-map-ingest.js`, `fare-map-date-pass.js` | EC2 job every 1–3 days: Travelpayouts cheapest one-way fare per origin × destination × month, then daily date rows for the 30 cheapest routes | Free API. Rows in DynamoDB (`F#<origin>#<month>`, `D#…`) with TTL |
| Fare store | `domain/fare-map/fare-map-store.js` | One Query reads every destination from an origin in a month | Single table, also holds memories and quota rows |
| Opportunity catalogue | `domain/opportunities/*` | Precomputed 2–3 city groups per origin (S3, versioned) | `opportunity-candidate-source.js` restricts **which** groups the optimizer plans, keeping the optimizer's contract. **This is the pattern for an Explore candidate source** |
| Optimizer | `domain/fare-map/fare-map-optimizer.js` (1,586 lines) | Beam search over cities, durations and roles, 90% budget gate, visitor seed | Week 1: stable seed, short trips |
| Orchestrator | `domain/tours/generated-tour.js` (4,502 lines) | Loads memories in parallel, calls the optimizer or the catalogue source, runs the verification pool loop, roles and upgrades | Week 1: route dedupe, member fill |
| Verification budget | `domain/live-fares/verification-session.js` | Send cap (20), deadline (15 s), accounting, stable seed | Every live provider call goes through it |
| Ignav live | `providers/flights/ignav/ignav.js`, `domain/live-fares/ignav-live-fares.js`, `ignav-fare-cache.js` | Live one-way fares, booking links. Shared 15-minute cache with a DynamoDB lease, so concurrent searches coalesce | Week 1 layover rule in `flight-quality-rule.js` |
| Ignav quota | `providers/flights/ignav/ignav-quota.js` | DynamoDB ledger: daily and billing caps, warning thresholds, stop row, purpose caps (week 1) | **Not configured in production** |
| Nuitée live | `domain/live-fares/nuitee-live-stays.js`, `providers/stays/nuitee/*` | Live rates for the final trip, White Label hand-off, private-room classifier (hostel, dorm and shared-room patterns), per-search rate cache | Never stores rates |
| Memories | `flight-price-memory.js`, `hotel-price-memory.js` | Learned live ÷ planned ratios | Hotel memory uses Nuitée outcomes: compliance review applies |
| Provider router | `providers/flights/flight-provider-router-683c.js`, `flight-provider-contract-683c.js` | Provider-neutral flight evidence contract | A place for SerpApi flight evidence |
| Links | `providers/links/partner-links.js`, `providers/stays/stay22/*`, `providers/stays/agoda/*` | Partner links and provenance labels | Revenue routes for fallback stays |
| Failure scope | `domain/opportunities/verification-failure-scope.js` | How long a failed check keeps a route out (transient, price 30 min, availability 30 min, schedule 6 h) | Reused for provider fallbacks |

## 3. Provider roles (provisional)

| Provider | Role | Data rule (current understanding) | Revenue |
|---|---|---|---|
| **Travelpayouts** | Free worldwide base layer: cached fares and date rows for every origin; flight affiliate links | Stored today (collector) | Aviasales affiliate commission on flight clicks (V2-005) |
| **SerpApi Explore** | Live destination discovery for the top origins: Google's destinations, dates, round-trip prices, low-cost carriers | Live only, plus SerpApi's own free one-hour cache, until SerpApi confirms storage in writing | None |
| **SerpApi Google Flights** | Supplementary: price level labels ("low", "typical"), audit samples, evidence when Ignav has no fare | Live only; labelled, not live-verified | None |
| **Ignav** | Flexible dates (calendar collector, V2-010), live verification, booking links | Storage of fares permitted in writing; results reusable for up to 30 minutes | None (links are not affiliate) |
| **Nuitée** | **Primary** live accommodation: price, private-room check, booking through White Label | Live only; Price Index never stored or used for estimates | Commission via the margin GlobeVoy sets |
| **SerpApi Google Hotels** | **Secondary**: fallback evidence when Nuitée has no usable offer; hostel coverage check | Live only until SerpApi confirms storage or display | None directly. The booking link goes to Agoda or Stay22, which pay commission |

## 4. Fit with the recommendation engine (topic 1)

1. **Explore as a candidate source.** A new `domain/discovery/explore-candidate-source.js` follows `opportunity-candidate-source.js`:
   - it returns the optimizer's exact contract;
   - it only adds destination ids to the optimizer's candidate set, so every rule after it is unchanged (eligibility, entry rules, 90% gate, roles, verification);
   - Explore destinations are matched to registry cities by airport code (`destination_airport.code`) and `destination_id` kgmid. Unmatched destinations are counted, not used: they show registry gaps worth filling.
2. **Explore prices as priors, not prices.** Explore's round-trip price is per person or for the party (Trial A decides). It gives a better first and last leg estimate for single-city trips than a cached one-way fare. It enters the optimizer next to the Travelpayouts fare, with its own learned ratio in `flight-price-memory.js` (a new `source` field). Every shown trip is still live-checked by Ignav.
3. **Google Flights and Google Hotels sit behind the existing verification**, as adapters called only when Ignav or Nuitée fail for a leg or stay. They use the same send meter, so they can never exceed the 20-send, 15-second budget.

## 5. Single-city and multi-city optimization (topic 2)

| Trip shape | Leg prices used in planning | Verified by |
|---|---|---|
| Single city, round trip | Explore round-trip prior (where Explore covers the destination), else Travelpayouts out and home; Ignav calendar for dates (V2-010) | Ignav, each leg one way |
| Multi-city (2–3 cities) | First leg: Explore or Travelpayouts. Inter-city and home legs: Travelpayouts fare map and date rows, Ignav calendar for shortlisted pairs. **Explore cannot price these legs:** it only prices origin → destination round trips | Ignav, each leg |
| Stopover (V2-021) | Ignav calendar for both halves; hotel by the permitted model | Ignav + Nuitée |

**Joint use:** Explore finds where the cheap first legs go (for example, 55 destinations from Toronto). The optimizer then builds multi-city groups around those anchors using the fare map, which already holds the onward legs. With the V2 DP planner (V2-012), Explore anchors become the DP's first-leg candidates and the fare map supplies the transitions. This is the same split as today: candidates come from one place and transitions from the fare map. Explore only adds anchors.

## 6. Worldwide coverage (topic 3)

Measured: one Explore request without a region covered only the area around the origin (4 countries). Coverage plan:

1. **Base layer: Travelpayouts, every origin, free.** Already worldwide (about 1,000 destinations per origin-month). It stays the fallback when Explore is absent, fails or is over quota.
2. **Explore for the origins that carry most searches** (Toronto first, then the five Canadian origins of V2-024). The long tail of origins uses the base layer only.
3. **One Explore request per region the budget can reach.** Region list (Freebase ids from Wikidata; Europe confirmed by SerpApi, the rest to be confirmed by Trial A and one later test):
   - North America `/m/059g4`, Europe `/m/02j9z`, Asia `/m/0j0k`;
   - South America `/m/06n3y`, Africa `/m/0dg3n1`, Oceania `/m/05nrg`, Caribbean `/m/0261m`.
4. **Region pruning by budget**, from the stored fare map. For each origin and region, the cheapest Travelpayouts fare × the learned live ratio gives a floor. A region is skipped when its floor round trip exceeds about 60% of the spendable budget. At C$700 from Toronto this leaves North America and the Caribbean.
5. **Metro airports in one request:** `departure_id` accepts a comma-separated list (for example `YYZ,YTZ`), so one request covers a metro area.
6. **Flights Deals** (one request per origin, no region parameter) is a candidate for a worldwide "deals" layer; test with one request.

## 7. Request deduplication and permitted caching (topic 4)

| Provider | Within one search | Across searches | Stored by GlobeVoy | Basis |
|---|---|---|---|---|
| Travelpayouts | One Query per origin-month | Fare map (1–3 day refresh) | Yes | Existing collector |
| SerpApi (all engines) | In-flight coalescing: identical parameters share one promise | **SerpApi's own one-hour cache: identical requests are free and not counted.** Use canonical parameters so all customers in the hour hit it | **No**, until SerpApi confirms in writing | SerpApi Search API docs |
| Ignav | Shared fetch per route-date | `ignav-fare-cache.js`: 15-minute shared cache with a DynamoDB lease (Ignav's FAQ allows reuse up to 30 minutes) | Fares: yes (written permission) | Existing |
| Nuitée | `rateCache` per search (an identical body is sent once) | **None** | **No** amounts. Analytics records pass or fail only | Nuitée written answer |

**Canonical SerpApi parameters** maximise the free cache:
- fixed `currency`, `gl` and `hl` per market;
- `month=0`;
- `adults=1` for Explore if prices turn out per person (multiply for the party; Trial A decides). Otherwise the cache is split by party size;
- a fixed trip length per page type;
- no customer-specific parameters (budget is applied after the response).

**Deduplication across sources:**
- the optimizer's candidate set merges Explore and fare-map destinations by registry city id;
- the week 1 `FARE_MAP_DEDUPE_ROUTES` keeps each route once in the verification queue;
- route dedupe also runs before any fallback call, so a fallback is never sent twice for the same leg or stay.

## 8. Fallback and failure recovery (topic 5)

| Failure | Detection | Fallback | Shown to the customer |
|---|---|---|---|
| Explore error, timeout (>5 s), quota stop, or region id rejected | HTTP status, deadline, quota guard | Fare map and catalogue only (today's path) | Nothing different |
| Ignav has no fare within the layover rule | `no-fare-within-layover-rule`, `no-usable-fare` | (1) Next-best date from the Ignav calendar or date rows, within the stay rules. (2) SerpApi Google Flights for the same leg, **if the send budget allows** | (1) A normal verified trip. (2) "Price seen on Google, not verified", not counted toward the 90% gate's verified total. Hidden until the V2-022 decision on labelled estimates |
| Ignav timeout or 5xx | Existing classification | Retry once inside the deadline; then the route is transient (`verification-failure-scope.js`) | Other trips |
| Nuitée has no usable or private offer | `no-usable-offer`, `no-confirmed-private-room` | SerpApi Google Hotels for the same city, dates and occupancy (same filters) | "From C$… on Google Hotels" plus an Agoda or Stay22 booking link. The trip is labelled "hotel price not confirmed" |
| Nuitée error or timeout | `rates-*` categories | No SerpApi call for transient errors (prices exist; Nuitée just failed); the route is transient | Other trips |
| SerpApi quota or spending cap reached | Provider-neutral quota guard (section 11) | All SerpApi features switch off for the period: today's behaviour | Nothing different |
| A provider's error rate above a threshold | Rolling error rate per provider (verification telemetry) | Circuit breaker: skip that provider for 5 minutes | Nothing different |

Every fallback goes through the verification session (send cap and deadline) and is behind its own flag, off by default.

## 9. Latency and parallel requests (topic 6)

Current p95 is about 16 s; the V2 target is the first card within 4 s (progressive) and all checks within 15 s.

| Step | Measured | Plan |
|---|---|---|
| Memory loads | under 1 s, parallel | Unchanged |
| Explore (per region) | 3.8 s, from one request | All selected regions **in parallel**, started together with the fare-map reads. Hard deadline 5 s. Regions that finish late are dropped from this search but warm SerpApi's cache for the next search in the hour |
| Optimizer | about 1–3 s | Starts with fare-map candidates at once; Explore candidates merge in when they arrive, or (progressive, V2-022) in a second batch of cards |
| Ignav live leg | 3.1 s for the comparable Google Flights search; Ignav measured in the existing telemetry | Parallel per trip, shared cache |
| Nuitée live stay | up to 12 s timeout | Parallel per trip |
| Fallbacks | Google Hotels 2.2 s; Google Flights 3.1 s | Only inside the remaining deadline; never start a fallback with less than 4 s left |

## 10. Monthly API costs (topic 9)

**Assumptions** (to be replaced by measured values after the trials):
- **Explore (live):** 1.5 regions per search after budget pruning. SerpApi cache hit rate rises with volume: 0% at 100 searches, 20% at 500, 35% at 1,000, 60% at 5,000, 70% at 10,000.
- **SerpApi fallbacks:** 0.1 Google Flights request per search (labels and Ignav gaps) and 0.15 Google Hotels requests per search (Nuitée gaps, about 1 stay in 10).
- **Ignav:** 5 live requests per search with 20% cache hits, at US$0.002 each. Plus the calendar collector (V2-010): Toronto about 3,500 requests a month; 5 origins at 5,000 searches; 10 origins at 10,000.
- **Nuitée:** about 4 rate searches per search. Free within a 5,000:1 search-to-book ratio.
- **Travelpayouts:** free.
- **SerpApi plans:** Free 250, Starter US$25 for 1,000, Developer US$75 for 5,000, Production US$150 for 15,000.

| Searches a month | Explore requests | SerpApi fallbacks | SerpApi total → plan | Ignav live | Ignav calendar | **Total a month** | Per search |
|---|---|---|---|---|---|---|---|
| 100 | 150 | 25 | 175 → Free, US$0 | US$0.80 | US$7 | **about US$8** | US$0.08 |
| 500 | 600 | 125 | 725 → Starter, US$25 | US$4 | US$7 | **about US$36** | US$0.07 |
| 1,000 | 975 | 250 | 1,225 → Developer, US$75 | US$8 | US$7 | **about US$90** | US$0.09 |
| 5,000 | 3,000 | 1,250 | 4,250 → Developer, US$75 | US$40 | US$35 | **about US$150** | US$0.03 |
| 10,000 | 4,500 | 2,500 | 7,000 → Production, US$150 | US$80 | US$70 | **about US$300** | US$0.03 |

Notes:
- **At 1,000 searches the plan boundary matters.** With tighter region pruning (1.2 regions per search), SerpApi stays under 1,000 and Starter (US$25) suffices, bringing the total to about US$40.
- **If SerpApi permits stored Explore results,** a scheduled refresh costs about 22 requests per origin a month regardless of searches. At 10,000 searches and 10 origins, SerpApi needs about 2,700 requests (Developer, US$75), for a total of about US$225.
- **Nuitée stays free only if bookings keep up:** 4 rate searches per customer search need at least 1 booking per 1,250 searches (1 at 1,000 searches a month, 8 at 10,000). Below that, Nuitée "may bill" excess searches. Track the ratio monthly.
- **The Nuitée Price Index (US$0.05 a request) is not used:** it may not be stored or used for estimates.

## 11. Quota protection and spending limits (topic 10)

Reuse `ignav-quota.js` rather than writing a second guard. It already has a DynamoDB ledger, daily and billing-period caps, warning thresholds, a stop row, and purpose caps (week 1). Generalise it into `providers/shared/provider-quota.js` with a provider prefix (`IGNAV_QUOTA_*` stays as is; add `SERPAPI_QUOTA_*`):

| Control | SerpApi (proposed, Starter plan) | Ignav (proposed in week 1) |
|---|---|---|
| Billing-period cap | 900 (90% of the plan) | 10,000 |
| Daily cap | 45 | 670 |
| Hourly cap | 150 (plan limit 200 an hour) | — |
| Purpose caps | explore 600, flights 100, hotels 200 | calendar 3,500, booking-link 500 |
| Per-search cap | 3 SerpApi requests | Verification session (20 sends overall) |
| Warnings | 50, 80, 95% | 50, 80, 95% |
| Stop row (kill switch) | `SERPAPISTOP#<account>` | `IGNAVSTOP#<account>` |
| Failure mode | Fail closed: a SerpApi feature switches off, the search continues on today's path | Same |

Further rules:
- **Count only what SerpApi charges:** successful, non-cached searches. A response served from SerpApi's cache costs nothing and shouldn't use quota. If SerpApi's response metadata doesn't say a result was cached, count every successful request (safe side).
- **Reconcile daily** against SerpApi's account endpoint (searches left this month).
- **Configure the Ignav cap in production before any of this.** It is still not set.

## 12. Budget accuracy and flight quality (topic 7)

- **The 90% protected budget gate stays unchanged.** Only live-verified Ignav and Nuitée prices count toward a "fits your budget" claim.
- **Planning accuracy:** each flight price source gets its own learned live ÷ planned ratio in `flight-price-memory.js`:
  - Travelpayouts: 1.89× today;
  - Explore and the Ignav calendar: measured after the trials.
  
  The optimizer uses the source's ratio, so a trip planned on Explore's price is less likely to fail its live check.
- **Flight quality:** the week 1 layover rule (direct within 15%, connections under 4 h, 4–24 h rejected, 24 h+ as stopovers) applies to Ignav results. The same rule applies to SerpApi Google Flights evidence, which returns layover durations. Explore's `number_of_stops` and `flight_duration` filter out poor anchors early (for example, more than 1 stop, or more than 1.5× the direct duration).
- **Price labels:** Google's `price_insights` (low, typical, high, typical range) can label a verified Ignav price as "lower than usual" for the same route and date. Show this only if SerpApi permits display.

## 13. Optional hostel preference (topic 8)

| Preference | Who can choose it | Nuitée (primary) | SerpApi Hotels (fallback) | Planning price |
|---|---|---|---|---|
| Hotels (default) | Everyone | Today's rules: private rooms, hostels never for 2+ travellers | `hotel_class` filter | Permitted hotel model |
| Well-rated hostel, **private room** | Any party | Hostel `hotelTypeIds` + `minRating`; keep only rates the existing classifier confirms as private. Unknown names count as unconfirmed | `property_types=14`, rating 4.0+; room type can't be confirmed, so reference only | Hostel tier of the permitted model (to be added: lower regional figures) |
| Well-rated hostel, **shared dorm** | **Solo travellers only, opt-in** | Same filter; keep rates classified as shared | Same, 1 adult | Hostel dorm tier |

Implementation:
- a `stayStyle` query field (`hotel` default, `hostel-private`, `hostel-dorm`);
- `nuitee-live-stays.js` reads it to add `hotelTypeIds` and flip the classifier's accepted class;
- labels: "Private room in a hostel" and "Bed in a shared dorm".

Trial B measures how many Nuitée hostel offers can be classified. If too many are "unknown", ship private rooms first and dorms later.

## 14. Integration with week 1 and V2 (topic 11)

| Plan item | Hybrid design |
|---|---|
| Week 1 flags (layover rule, stable results, route dedupe, short trips, purpose caps, member fill) | Unchanged and still first to enable. The layover rule also governs SerpApi flight evidence; purpose caps become the template for SerpApi caps |
| V2-001 Ignav flexible-search docs | Unchanged |
| V2-005 business permissions | **Add:** SerpApi storage, planning and display; Nuitée live comparison and hostel preference; Travelpayouts flight affiliate |
| V2-010 Ignav calendar collector | Collect calendars only for routes Explore and the fare map shortlist |
| V2-011 calibration report | Add Explore and SerpApi Flights as sources in `flight-price-memory.js` |
| V2-012 DP planner | Explore anchors as first-leg candidates; fare map as transitions |
| V2-013 verification planner | Fallback calls priced as sends; p(pass) by price source |
| V2-020 hotel prior | Permitted model plus a hostel tier; SerpApi Hotels data only with written permission |
| V2-021 stopovers | Unchanged |
| V2-022 progressive delivery | Explore candidates arrive in the second batch; labelled fallback evidence depends on this decision |
| V2-023 shadow mode | Every hybrid feature runs in shadow first (provider calls made, results logged as counts only, nothing shown) |

## 15. Reuse, modify, replace

| Component | Decision | Change |
|---|---|---|
| `ignav.js`, `ignav-live-fares.js`, `ignav-fare-cache.js`, `flight-quality-rule.js` | **Reuse** | None |
| `verification-session.js` | **Reuse** | Fallback adapters register as send types (`serpapi-flights`, `serpapi-hotels`) |
| Fare collector, fare store, opportunity catalogue | **Reuse** | Add a region-floor read (cheapest fare per origin and region) for Explore pruning |
| `opportunity-candidate-source.js` | **Reuse as the pattern** | New `explore-candidate-source.js` with the same contract; both can run (union of candidates) |
| `fare-map-optimizer.js` | **Modify (small)** | Accept per-destination priors with a `source` field, and the source's learned ratio |
| `generated-tour.js` | **Modify (small)** | Call the Explore source in parallel; fallback hooks after Ignav and Nuitée failures |
| `nuitee-live-stays.js` | **Modify** | `stayStyle`: hostel type filter, dorm acceptance for solo opt-in |
| `ignav-quota.js` | **Modify → generalise** | `provider-quota.js` with provider prefixes; Ignav behaviour and fingerprint unchanged |
| `flight-price-memory.js` | **Modify** | `source` field |
| `flight-provider-router-683c.js` | **Modify** | SerpApi Google Flights evidence adapter (evidence only, not bookable) |
| `partner-links.js`, Agoda, Stay22 | **Reuse** | Links for fallback stays |
| `providers/flights/serpapi/` (client, Explore, Flights), `providers/stays/serpapi-hotels/` | **New** | Key from Secrets Manager, canonical parameters, in-flight coalescing, quota guard, no storage |
| `ops/serpapi/*` trial scripts | **Reuse** | Their parsing becomes the adapters' tests (with synthetic fixtures, never real responses) |
| Price Index planning path (`PRICE_INDEX_*`) | **Replace** | With the permitted hotel model; switch the flags off (compliance) |
| Hotel price memory from Nuitée outcomes | **Review** | Confirm with Nuitée whether learned ratios count as "use in estimates"; until then, pass or fail only |

## 16. Phased implementation proposal

Each phase is behind flags that are off by default. Each one runs offline in the harness, then in shadow mode, then for a small share of traffic, with owner approval before any production change.

| Phase | Content | Depends on | Exit criterion |
|---|---|---|---|
| **0. Decide** (no code) | Trial A and B results; written answers from SerpApi and Nuitée; Ignav cap configured; Price Index flags off; week 1 flags enabled one by one | — | Provider roles confirmed or changed |
| **1. Foundations** | `provider-quota.js` (generalised); SerpApi client with Secrets Manager key, canonical parameters, coalescing, 5 s timeout, circuit breaker; synthetic fixtures and unit tests; harness knobs for SerpApi latency and failure | Phase 0 | Tests pass; the harness shows no change with flags off |
| **2. Explore discovery** | `explore-candidate-source.js`, region pruning from the fare map, registry matching, Explore priors and their own learned ratio; shadow mode first (log counts: destinations, matches, new candidates) | Phase 1; per-person answer from Trial A | In shadow: more distinct verified trips per search, no rise in p95, SerpApi use within caps |
| **3. Accommodation** | `stayStyle` hostel preference on Nuitée; SerpApi Hotels fallback with partner links and labels | Phase 1; Trial B; Nuitée confirmation | Hostel offers classified; fallback raises shown trips without budget violations |
| **4. Flight intelligence** | SerpApi Google Flights price labels and the Ignav-gap evidence; weekly audit sample | Phase 1; SerpApi display permission | Labels agree with Ignav prices; audit report |
| **5. V2 integration** | Ignav calendar collector for shortlisted routes; DP planner with Explore anchors; verification planner with fallback costs; progressive delivery; stored Explore refresh only with SerpApi's written permission | Phases 2–4; V2 plan | V2 harness metrics (§11 of the V2 strategy) |

Order of value per effort: Phase 0 → 1 → 2 (largest gain: discovery) → 3 → 4 → 5.

## 17. Open questions and risks

| Question or risk | Effect | Settled by |
|---|---|---|
| Is Explore's price per person or for the party? | Cache key design and planning priors | Trial A request 4 |
| Are the Asia and North America region ids accepted? | Coverage plan | Trial A requests 2–3 |
| Does Google find fares Ignav lacks (low-cost carriers)? | Value of Google Flights evidence | Trial A request 5 |
| How much of Google's hotel and hostel inventory does Nuitée sell, and at what price? | Value of the SerpApi Hotels fallback | Trial B |
| SerpApi storage, planning and display rights; Google v. SerpApi litigation | Whether results can be shown or stored | Written answer; legal review. Production plan includes the Legal Shield (US$2 million, US courts) |
| Nuitée's 5,000:1 search-to-book ratio at scale | Possible search charges | Monthly ratio tracking |
| Explore adds latency | p95 | Parallel start, 5 s deadline, progressive delivery |
| Fallback evidence that isn't live-verified | Trust in the budget claim | Never counted as verified; labelled; hidden until V2-022 decision |
