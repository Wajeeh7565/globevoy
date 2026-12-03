# GlobeVoy recommendation engine: independent assessment and V2 design

Prepared on 2 December 2026 by Claude, acting as independent reviewer. This is a read-only assessment: nothing was implemented, deployed or changed in production, and no paid supplier request was made. The GV-REC-AVAILABILITY-004 evaluation kept running and was not touched. Restricted Nuitée data was not used.

**Inputs:** the repository at `main` 534df32, whose engine is identical to production 3b0a292 (Lambda V37), production CloudWatch logs and DynamoDB metadata (read-only), the November 30 meeting transcript, earlier reports in `docs/recs-v2/` (in particular `PRICE_GAP_INVESTIGATION_NOV30.md`, `GV_REC_AVAILABILITY_003.md` and `GV_REC_AVAILABILITY_004.md`), and published research.

**Labels used throughout:**
- **[Fact]**: verified in code, logs or data, with the location given.
- **[Judgment]**: my engineering opinion.
- **[Assumption]**: something I believe but could not verify.
- **[Speculative]**: an idea worth testing, with no evidence yet.

---

## 0. The short version

1. **GlobeVoy's vision is realistic, but the current engine is solving the wrong problem first.** It is a sophisticated search, a beam search over a fare graph, running on **wrong prices**.
   - [Fact] Cached flight prices are a median **1.89×** too low against live Ignav (`PRICE_GAP_INVESTIGATION_NOV30.md`, 84 route-dates).
   - [Fact] Hotels at plan time are now a **hard-coded nightly figure per region cluster × 1.3**. Eastern North America is US$118, Mexico/Caribbean US$76 (`global-route-graph.js:537`, `fare-map-optimizer.js` `hotelMargin`). Before containment, hotels were planned 39% *above* live.
   - [Judgment] No ranking model, ML or otherwise, can recommend well when the price of every candidate is off by 40–90%.
2. **The meeting's main complaints are explained by the evidence. ML would not fix any of them.**
   - "Nothing under C$1,600 from Toronto": [Fact] offline at C$700, the planner finds **114 complete routes and rejects all 114 on budget** (4-night minimum, hotels at the region constant × 1.3, 10% reserve).
   - "It's random": [Fact] `FARE_MAP_VISITOR_VARIETY=on` deliberately randomises the pool per request, and the page sends no seed.
   - "30-hour flights to Dubai": [Fact] the live Ignav call never sets `max_stops` or a duration limit (`ignav.js:239` supports it, but no caller passes it).
3. **The biggest problem to solve is price truth**, in this order: a flight calendar (now possible with Ignav's caching permission), a commercially permitted hotel price prior, and then scoring for the probability that a trip fits the budget. Search and ranking come after that.
4. **ML is not necessary now and is not possible yet.**
   - [Fact] Production served **86 live searches in 30 days**. The analytics tables hold 227 searches and **3 users**.
   - [Judgment] Learning-to-rank needs thousands of sessions with impressions and outbound clicks. Use transparent weighted scoring plus exact optimisation now, log the data properly, and revisit ML when the minimums in §9 are met.
5. **Engineering direction: build a separate V2 *planner* (option C, kept narrow) behind the existing API.**
   - Reuse the providers, the verification session, the pricing and presentation layer, the city data, the analytics and the website.
   - Stop patching `generated-tour.js` (261 KB) and `fare-map-optimizer.js` (136 KB), which are controlled by 71 `FARE_MAP_*` flags.
   - Prove V2 offline on identical scenarios before any traffic sees it. This is not a platform rewrite.
6. **Keep Node.js for everything online. Use Python for offline data work, which already happens in `ops/analytics/*.py`.** No measured result justifies migrating the backend.
7. **The commercial risk nobody has raised:**
   - [Fact] Every Ignav booking link is marked `commissionOnBookingLinks: false` (`ignav.js:369`), so flight referrals through Ignav currently earn nothing.
   - [Fact] Hotels go through Nuitée, under terms that are now restrictive.
   - [Judgment] Revenue capture needs a decision as urgent as recommendation quality.

---

## 1. Clean-slate design (written as if no engine existed)

### 1.1 Problem formulation

The user gives an origin *o*, a budget *B*, a party size and optional preferences. A **trip** is a sequence of stays (c₁, n₁), …, (c_k, n_k) with k ≤ 4, a departure date d₀ within the next ~180 days, and flight legs o→c₁→…→c_k→o, where each leg departs on the day the previous stay ends.

The engine maximises:

```
U(trip) = Σ_i  V(c_i, month) · g_i(n_i)          (value of the experience)
        − λ_t · travel_hours − λ_l · layover_penalty − λ_b · backtracking   (friction)
        − λ_r · risk(trip)                                 (price uncertainty)
```

subject to:

- **P( live_flights + live_hotels ≤ 0.9·B ) ≥ α.** This is a chance constraint, so the budget is treated as a probability.
- Per-city stay limits n_min(c) ≤ n_i ≤ n_max(c).
- Allowed connections only: under 4 hours (configurable), never 4–24 hours. A connection of 24 hours or more becomes a planned stopover (see GV-REC-V2-021), never an ordinary connecting flight.
- Entry, visa and safety eligibility, and the date window.

Where:

- **g_i(n)** is concave: the first nights in a city are worth the most and later nights add less. n_min and n_max come from city size and depth, which matches what Mehdi and Vamsi described: "Qatar 1–2 days, Paris much more".
- **V(c, month)** is the city's value: appeal, seasonality, uniqueness and preference fit.
- **risk** is the spread of the price distributions.

**[Established]** This is a *time-dependent orienteering problem with time windows and a budget*, also called a prize-collecting or tourist trip design problem. It is well studied in operations research; see Gavalas et al. 2014, *A survey on algorithmic approaches for solving tourist trip design problems*, J. Heuristics 20(3), and Gunawan, Lau and Vansteenwegen 2016, EJOR 255(2). Usually the prize is collected at points of interest within a day. Here the "nodes" are cities, the edges are time-dependent flight prices, and stays have variable length.

**[My proposal]** Two changes from the textbook version:

1. Replace the deterministic budget constraint with a **chance constraint built from calibrated price distributions**. A trip is only worth a paid live check if it is *likely* to pass.
2. Turn verification into **choosing the set of trips to check that maximises the expected number of *distinct* trips that pass**. That objective is monotone submodular, so greedy selection with a diversity term is near-optimal.

### 1.2 Why exact search is affordable here

The instance is small. Take about 500 destination cities, k ≤ 4 cities, stays of 2–7 nights and 180 departure dates.

- With a **(city, day) state graph** and **label-setting dynamic programming with dominance pruning**, a label is dominated when it reaches the same (city, day) at a higher cost and lower utility.
- Restricting onward legs to each city's ~30 cheapest or nearest neighbours leaves a search in the low millions of labels.
- That takes milliseconds to a second in Node once the price data is in memory. [Judgment, to be confirmed by the prototype benchmark]

Beam search, which is what GlobeVoy uses now, is a reasonable heuristic. It throws away good trips at every depth when the beam is narrow, though, and its quality depends on hand-tuned widths. An exact DP over pruned states removes that whole class of tuning.

### 1.3 Data to collect, and where to store it

| Data | Source (permitted) | Storage | Refresh |
|---|---|---|---|
| **Flight calendar**: lowest price per directed airport pair per date for 6 months, plus stops, duration and carrier where available | **Ignav cheapest-dates / flexible search** (31 dates per request; storage and commercial use confirmed in writing) | One raw S3 object per pair and month. One compact **per-origin matrix** (dest × date → price, stops, duration), about 1–5 MB, loaded into Lambda memory | Months 0–2 weekly, months 3–6 every two weeks, hot pairs more often |
| Live fares observed during verification | Ignav (same permission) | Append-only log in S3 or DynamoDB, used to calibrate the calendar against live prices | Continuous |
| **Hotel price prior**: an expected nightly price distribution per city × month × quality tier | **Not Nuitée.** See §6 | Small table (city × month × tier → median and spread) | Monthly |
| City features: size and depth, themes, recommended nights, hotel supply depth, airport connectivity, seasonality, entry rules | Existing catalogue, Agoda supply summary (counts only, no prices), public sources, LLM-drafted and human-reviewed | Versioned JSON in the repository (as now) | Quarterly |
| Behaviour: searches, impressions, clicks, outbound referrals, saves | Own DynamoDB analytics plus GA4 (with consent) | DynamoDB to an S3 export, analysed in Python | Daily |

### 1.4 The online pipeline

```mermaid
flowchart LR
  Q[origin, budget, party, prefs] --> F[Feasible set<br/>price matrix in memory]
  F --> S[Exact DP over city x day<br/>chance-constrained]
  S --> P[Pareto set per shape<br/>1/2/3/4 cities, months]
  P --> R[Score U and diversify<br/>MMR or DPP]
  R --> V[Verification planner<br/>max expected distinct passes<br/>per request and second]
  V --> L[Live check: Ignav + Nuitee<br/>20 sends, 15 s, 90% gate]
  L --> O[Cards: live first,<br/>progressive updates]
  L -. outcomes .-> C[Calibration log<br/>flights only; hotels only if permitted]
```

- **Discovery is not separate from optimisation.** "Affordable destinations" are simply the cities that appear in feasible labels. The exploration is exhaustive over the in-memory matrix, so it uses no API calls.
- **Dates, routes and durations are optimised together** by the DP, because a label carries (city, day, cost so far, utility so far).
- **Stopovers.** The calendar stores the stops on the best itinerary. When a 1-stop itinerary connects through a catalogue city X, the DP can also build o→X (n nights)→c, priced from the calendar. A layover of 4–24 h is rejected outright.
- **Diversity.** Greedy maximal marginal relevance (MMR) over the Pareto set, penalising shared countries, shared months and the same trip shape. A determinantal point process is optional later.
- **Consistency.** Every tie-break is deterministic (a hash of the inputs and the day). Variety comes only from "Show other trips", which excludes what has been seen. There is no randomness on the first page.
- **Progressive delivery.** First return the top 3–6 plans with **honest ranges** ("C$1,150–1,300, estimate"), then upgrade each card to a live price as verification completes, or drop it. This lifts the 15 s single-shot limit that caused GV-REC-AVAILABILITY-003. **[Product decision]** Today's policy, `FARE_MAP_SHOW_ESTIMATES=false` (GV-LIVE-ONLY), forbids showing estimates. Mehdi described the same idea in the meeting ("800 to 825 … then 810"). The cards would need to be clearly labelled.

### 1.5 Which trips get paid verification

For each candidate *t*:

- **p(t)** = P(passes live) comes from the calibrated distributions: flight price × observed live/calendar ratio, plus the hotel prior and its spread.
- **cost(t)** = maximum sends (legs + 2 × stays), and its expected latency.

Choose the batch greedily to maximise Σ p(t) · value(t) · novelty(t | already chosen) per send, under the 20-send cap and the deadline.

This is the step that turns "1 card of 3" into "3 of 3": today the queue is ordered by *planned use of the budget*, not by *probability of passing*. [Fact] `PRICE_GAP_INVESTIGATION_NOV30.md` §3: a simple rescoring predicted the live outcome 12 out of 14 times. The current plan was right 4 out of 14.

### 1.6 Ranking, and where ML belongs

| Layer | Method | Why |
|---|---|---|
| Feasibility and route quality | **Exact optimisation** (DP with dominance) | Hard constraints, small instance, explainable, deterministic |
| City value V(c, month) | **Transparent weighted scoring**. Weights are set by the founders, then tuned by A/B tests or pairwise human judgments | No behaviour data yet. Weights are GlobeVoy's own intellectual property and easy to audit |
| Price calibration | **Simple statistics first**: per-pair and per-region live/calendar ratios, quantiles | This is where the error is. It needs hundreds of observations, not millions |
| Hotel prior | Hierarchical / **hedonic regression** (region → country → city, month, tier) on permitted data | An established method; see the hotel pricing studies in the references |
| Ranking from behaviour | **Later**: contextual bandit for exploration, then a LambdaMART-style learning-to-rank model once data exists | Not justified at 86 searches a month |
| LLMs | Offline only: draft city features, hidden-gem notes and descriptions, with human review. **Never trip generation** | Mehdi's point: GlobeVoy's own intellectual property, not an LLM wrapper |

### 1.7 Technology

- **Online engine:** Node.js on Lambda. The price matrices are typed arrays loaded from S3 at cold start, which removes 64–96 DynamoDB reads per search ([Fact] offline diagnostics show `reads: 64–96`). The optimisation kernel is plain JavaScript. If profiling ever shows a real hotspot, move only that kernel to WebAssembly. Do not move it to a Python service.
- **Collection jobs:** a scheduled Node or Python Lambda (EventBridge) writing to S3.
- **Analysis and training:** Python (pandas, scikit-learn, LightGBM) on exports, offline only.
- **Stores:** keep DynamoDB for user, analytics and cache point data. Use S3 for calendars and model artefacts. A relational or graph database is not needed at this scale.

### 1.8 What makes it defensible

[Judgment] What a competitor cannot copy quickly:

1. Its **own six-month fare calendar plus its live calibration history**, which becomes a dataset of the gap between cached and real prices.
2. **City value and duration models** built from GlobeVoy's own curation, tuned on its own users.
3. The **probability-aware verification planner**, which keeps paid requests cheap while trips still pass.

None of this is an algorithm a competitor lacks. The advantage comes from data assets and tuning that accumulate over time.

---

## 2. The existing system, examined after the design

### 2.1 Architecture as it is today

```mermaid
flowchart TB
  subgraph Offline jobs
    TP[Travelpayouts Data API<br/>cheapest per month per destination] --> ING[fare-map-ingest / date-pass / full-pass]
    ING --> DDB[(DynamoDB globevoy-fare-map<br/>811,429 items, 132 MB)]
  end
  subgraph Request: Lambda globevoy-recommendations
    UI[Website results page<br/>guest poolShow=1, member poolShow=3] --> GT[generated-tour.js 4,397 lines]
    GT --> OPT[fare-map-optimizer.js<br/>beam search GV-FAREMAP-BEAM-004]
    OPT --> DDB
    OPT --> CITY[city registry, grouped foundation,<br/>city-intelligence-510c, Agoda supply summary]
    OPT --> HOT[hotel plan: region constant x 1.3<br/>HPI and hotel memory OFF]
    OPT --> POOL[pool, roles, fallback tiers, rescue set]
    POOL --> VS[verification-session<br/>20 sends, 15 s]
    VS --> IG[Ignav one-way fares, no max_stops]
    VS --> NU[Nuitee live stays, private rooms, 90% gate]
    VS --> AN[analytics: gv-verification-invocation,<br/>analytics-searches]
  end
```

[Fact] In this repository: `fare-map-ingest.js` (Travelpayouts GraphQL `prices_one_way`, cheapest per destination per month), `fare-map-optimizer.js` (beam search), `generated-tour.js` (pool, verification scheduling, roles, upgrades, presentation), `verification-session.js`, `ignav.js` (only `/fares/one-way` and booking links are called), `nuitee-live-stays.js`, `accommodation-cost-map.js`, `global-route-graph.js`.

### 2.2 What already exists, and how good it is

| Capability | Exists? | Where | Assessment |
|---|---|---|---|
| Route optimisation (multi-city) | Yes | beam search, `fare-map-optimizer.js` | Sound idea. A heuristic beam with hand-tuned widths; quality is limited by its inputs |
| Calendar exploration | Partial | Travelpayouts monthly cheapest plus `fare-map-date-pass` (daily rows for some pairs) | Sparse and stale. Live price is 1.89× the cached price ([Fact], NOV30) |
| Weighted ranking | Yes | pool score, roles (Best use, Lowest cost, Something different), `destination-discovery` | Ranks by planned budget use, not by probability of passing |
| City intelligence | Yes | `city-intelligence-510c.json` (500 cities: themes, min/max nights, pace), grouped foundation, Agoda supply counts | **A real asset.** Keep it |
| Durations by city | Yes | `recommendedMin/MaxNights`, `maximumRecommendedNights` | Good. A global 4-night minimum still blocks low budgets |
| Stopovers as destinations | No | — | Missing |
| Layover control | No (live) | `ignav.js:239` supports `max_stops`, unused | Missing. Cheap to fix |
| Seasonality | Weak | via the hotel Price Index (now off) | Missing for flights and city value |
| Personalisation | Minimal | optional preferences | Fine for now |
| Diversity | Yes, randomised | `FARE_MAP_VISITOR_VARIETY` softmax | Causes inconsistency ("random") |
| Live verification scheduling | Yes, complex | `generated-tour.js` pool loop | Correct guards, tangled heuristics (GV-REC-AVAILABILITY-003/004) |
| Analytics | Yes | `globevoy-analytics-searches` (227 items), `-users` (3), CloudWatch invocation events, GA4 | A good schema start. Far too little volume for ML |

### 2.3 Architectural mistakes (my judgment)

1. **Optimising before measuring the inputs.** Many layers (hotel margin 1.3, upgrade ladders, top-ups, rescue sets, fallback tiers, guest order, abroad backups) compensate for price error *inside the search* rather than fixing the price. Each patch is reasonable on its own. Together they produce behaviour nobody can predict. GV-REC-AVAILABILITY-004 showed this: the "obvious" change made results worse, because guest heuristics were quietly doing the useful work.
2. **One monolith mixes four concerns.** Planning, verification scheduling, labelling and presentation sit in one 4,400-line file with very long lines, controlled by 244 distinct environment variables. That makes isolated testing and reasoning very hard.
3. **Randomness is used to create diversity.** Diversity should come from the objective (MMR), not from sampling. Sampling destroys consistency and makes every quality comparison noisy.
4. **The budget reserve is applied the same way everywhere.** A fixed 10% reserve plus hotels × 1.3 plus a 4-night minimum means a C$700 trip is impossible by construction.
5. **Live verification rules are written for "a single shot within 15 seconds".** That forces trade-offs between guests and members that progressive delivery would avoid.

### 2.4 Unnecessary complexity to retire

- Visitor-variety randomisation. Make it deterministic; keep rotation for "Show other trips".
- Hotel upgrade, top-up and role-upgrade ladders built on a price model that is now a regional constant.
- Opportunity catalogues, the Price Index and hotel memory code paths. They are disabled for compliance; archive them rather than keep carrying them.
- About 60 audit and evidence JSON files in `backend/data` that are not runtime inputs. Inspect each one's consumers before moving any (per AGENTS.md).

### 2.5 What to keep, improve or replace

| Keep as is | Improve | Replace with V2 |
|---|---|---|
| Providers (`ignav.js`, Nuitée live stays, booking links), `verification-session.js` (send cap, deadline, accounting), pricing and display budget (`traveller-pricing`, `budget-presentation`), eligibility and entry rules, city registry and intelligence, analytics events, the website and accounts | Ignav calls (`max_stops`, duration filters, cheapest-dates), the analytics schema (impressions, clicks, outbound referrals), the fare store (S3 matrices) | `fare-map-optimizer.js` beam and pool, the `generated-tour.js` pool loop and role and upgrade logic, the hotel plan constants |

### 2.6 What every search since analytics began shows (results (9).csv, 227 searches, 28 Nov - 2 Dec 2026)

[Fact] 185 searches from Toronto, 207 by guests, across 14 algorithm versions. Only 6 distinct guest IDs, so this is mostly team testing.

- **Thin pages:** 48 of 227 were empty (21%) and 131 showed exactly 1 trip. Guests averaged 1.17 trips, signed-in users 2.0.
- **Toronto below C$1,500:** 12 searches, 9 empty (75%), 0.25 trips on average.
- **Toronto at C$2,000-3,000:** 97 searches, 1.0 trip on average, 25% empty.
- **Most candidates never checked:** 1,781 of 2,417 (74%) had no live check.
- **Fewer than 2 in 5 checked trips pass:** 250 of 636 (39%). Failures:
  - 163 total over budget;
  - 116 business or date guard;
  - 36 hotels over budget;
  - 20 arrival or stay conflict;
  - 20 time limit;
  - 13 confirmed flights over budget.
- **Shown trips cost more than planned:** live vs plan median +12.9%, p90 +86.5%, and 42% came in more than 20% above plan.
- **Long flights reach users:** 243 of 660 shown legs (37%) take 12 h or more, and 95 take 20 h or more. 64 legs have 2 or more stops, and the worst took 46.7 h. 57% of shown trips include at least one such leg.
- **Low diversity:** 85 distinct cities across 255 shown trips. Mexico City appears in 66 (26%), Halifax in 33 and Guatemala City in 27; together the top 3 are 30% of all city appearances. 5 pages showed the same route twice.
- **Inconsistent:** of 24 groups with 3 or more identical searches, only 4 always showed the same first trip.
- **Slow:** latency median 13.6 s, p90 26.6 s, max 45.9 s.
- **Hotels:** figures removed. They came from Nuitée amounts kept in analytics rows from before containment, which are due for cleanup and must not be used.
- **Budget use:** median 75% of the entered budget.
- **Behaviour signal:** 132 impressions, 9 booking clicks, 9 partner clicks and 31 "show other" requests.
- **By version:** the earliest versions (28 Nov) showed 2.6-2.7 trips per page at 21-27 s. Later versions show 0.9-1.5 trips at 10-12 s. This is a correlation (budgets and testers differ between versions), but it suggests the latency cuts also cut availability.

### 2.7 Mehdi's 1 December spec: what to keep and what to change

**Keep:**
- two inputs, 3 packages and a 6-month window;
- one-way chaining and lowest-price dates (fed from the Ignav calendar);
- Group 1 / Group 2 cities. These already exist: `grouped-city-foundation.json` has 114 Group 1 and 381 Group 2 cities, with a hidden-gem-value subtype;
- a single WEIGHTS configuration;
- haversine anti-backtracking (already exists).

**Adopt:**
- reject layovers of 4–24 hours, treating under 4 hours as normal and 24 hours or more as a possible stopover (agreed on 30 November; built in week 1 as `FARE_MAP_LAYOVER_RULE`);
- a red-eye penalty;
- layover-to-stopover conversion, shown as separate bookings because of the self-transfer risk;
- mixing Group 1 and Group 2 cities, as a soft bonus.

**Change:**
- Do not use a Nuitée hotel price cache or Nuitée nightly rates for cost efficiency: this is not permitted.
- Do not use Travelpayouts cached prices for Stage 1, because they cause the 1.89x error.
- Do not verify only the top 3 (at a 40% pass rate this yields 1 trip); select checks by probability of passing.
- Do not generate a Python/FastAPI/PostgreSQL service with an LLM. It means a new server and a database that does not exist, and it loses the tested guards.

**Owners' decision:** using 85-98% of the budget conflicts with the 10% reserve.

**ML for weights: yes, learned from expert pairwise judgments first.**
1. A labelling page shows two trips and asks which is better. Mehdi, Vamsi and Wajeeh label about 100 pairs each.
2. Fit a Bradley-Terry (pairwise logistic) model: P(A beats B) = sigmoid(w . (x_A - x_B)), using the spec's six city scores plus price fit, travel hours, layovers and backtracking.
3. Accept it at 75% or more held-out agreement, and also measure how often the labellers agree with each other.
4. Refine with user outcomes only once 5,000 sessions and 500 positive outcomes exist, corrected for position and propensity.
5. Use the LLM to draft city scores for human review, never to build trips.

---

## 3. Impact of supplier restrictions

| Area | Impact of Nuitée containment | Severity |
|---|---|---|
| Candidate generation | [Fact] Hotel plan = region constant × 1.3 (no city or month level). Cheap cities in expensive regions are overpriced; expensive cities in cheap regions are underpriced | **High** |
| Hotel affordability estimate | Before containment, the plan was +39% vs live; now it is a cruder constant. No permitted way exists to learn from live Nuitée outcomes | **High** |
| Multi-city | Each extra city adds a hotel estimate with the same error, so errors compound with each city. Multi-city trips at C$1,500–3,000 suffer most | Medium–high |
| Live verification | [Fact] Still works: all stays in the production logs were quoted live, and private-room rules hold | Low |
| ML training | Live hotel prices cannot be used as training data without written permission | Blocks hotel ML on Nuitée data |

Ignav's caching permission changes the flight side completely. A complete calendar replaces the stale monthly-cheapest feed and removes the main error (1.89×).

---

## 4. Six-month fare calendar: collection strategy and cost

**[Assumption]** Ignav's "flexible search", listed in its docs, is the cheapest-dates endpoint. One request returns up to 31 departure dates for one directed pair. Billing is US$2 per 1,000 successful requests (confirmed by Ignav in writing, per the brief). It is not yet integrated: [Fact] our client calls only `/fares/one-way` and booking links. The response fields (stops, duration, one-way or return) must be confirmed in a free documentation read before the design is final.

**Requests per full refresh** (6 months ≈ 6 requests per directed pair):

| Scope | Directed pairs | Requests per refresh | Cost per refresh |
|---|---|---|---|
| Toronto ↔ 500 cities | 1,000 | 6,000 | US$12 |
| 5 Canadian origins (YYZ, YVR, YUL, YYC, YEG) ↔ 500 | 5,000 | 30,000 | US$60 |
| Onward legs between cities, 15 nearest each (multi-city) | 7,500 | 45,000 | US$90 |
| Onward legs limited to routes with any cached service (estimate ~3,000) | 3,000 | 18,000 | US$36 |

**Refresh policy:** months 0–2 weekly and months 3–6 every two weeks, which is about 2.9 full-equivalent refreshes a month. Event-driven refreshes add to that: a pair is refreshed when a live check shows drift over 25%.

| Plan | Requests / month | Cost / month |
|---|---|---|
| Toronto only + pruned onward legs | ~70,000 | **~US$140** |
| 5 origins + pruned onward legs | ~140,000 | **~US$280** |
| 5 origins + 15-nearest onward legs | ~215,000 | ~US$430 |

**Live verification** in production uses about 6–10 Ignav sends per search ([Fact], logs), which is US$0.012–0.02 per search. At 10,000 searches a month that is about US$200. **API cost is not GlobeVoy's constraint. Latency and hotel data are.**

**Storage:** a raw object per pair and month in S3 (a few MB in total), plus one compact matrix per origin. Toronto is about 1,000 pairs × 180 days, roughly 0.5–1 MB as typed arrays. **Retention:** keep everything. The history is the asset, because it shows price trends and seasonality.

**Testing:** after the first full refresh, sample 200 route-dates and compare with live one-way prices from verification traffic that is already happening, so no extra cost. Success: median live/calendar ratio within 1.00–1.15 and p75 ≤ 1.30, against today's 1.89 and 2.74.

---

## 5. City features and the value model

**V(c, m) = w₁·appeal + w₂·uniqueness (hidden gem) + w₃·season(m) + w₄·theme_fit(prefs) + w₅·connectivity − w₆·friction(entry, safety)**

The weights start from the founders' choices and are made explicit in one configuration file.

| Feature | Source | Notes |
|---|---|---|
| appeal | Popularity proxies: Wikipedia pageviews (free, open licence), airport passenger size, Agoda property count | Public data that is commercially usable. [Assumption] Check the licence of each source |
| uniqueness / hidden gem | Appeal high relative to popularity (for example, many good-rated properties and strong themes but low pageviews) | Mehdi: "anything not in trends is our hidden gem" |
| season(m) | Climate normals (public), events and holidays, flight calendar price level by month | The flight calendar gives demand seasonality for free |
| depth → n_min, n_max | `city-intelligence-510c` nights, plus size/attraction counts | Already exists |
| connectivity | From the calendar: number of nonstop pairs, median stops | New, and free once the calendar exists |
| friction | Entry and eligibility (exists), safety advisories | Exists |

Human checks: a monthly review of the top 50 shown cities per origin.

---

## 6. Hotel affordability without restricted Nuitée data

**The core constraint:** the plan needs an expected price per city × month × quality tier from a source that permits storage and use in planning.

My recommendation, in order:

1. **Obtain one commercially permitted hotel price source with storage rights.** Candidates:
   - **Agoda affiliate API**. [Fact] an `AGODA_API_KEY` is already configured on the Lambda, and the Agoda supply summary came from Agoda's partner feed.
   - Stay22, which is configured (`STAY22_AID`).
   - Travelpayouts hotel data.

   [Assumption] Each source's storage and planning-use terms must be confirmed **in writing**, as was done with Ignav. This is the single highest-leverage business task in this document.
2. **Build a hedonic hotel prior** (hierarchical regression: region → country → city, month, star tier, Agoda supply depth) from that permitted data, refreshed monthly. Published studies show tree ensembles beat linear hedonic models on hotel prices (Hu and Song 2022; Seville/Booking.com comparison).
3. **Until then, plan on ranges, not points.** Use the regional constants as the median with a wide spread, and let the chance constraint favour trips with headroom. Stop multiplying by 1.3 everywhere: [Fact] before containment, live hotels came in at or below plan.
4. **Ask Nuitée in writing** whether *pass/fail outcomes without prices* may be kept (for example, "this city × month passed at tier T"). If they permit it, that is enough to calibrate p(t). If not, do not keep them.
5. Let users see the hotel tier: "well-rated 3★ private room, from about C$X a night" is honest, and it matches what Mehdi found (an Ibis at US$55 in Cancún).

Do not restore Price Index collection, quote storage or hotel memory from Nuitée, and do not train on Nuitée prices.

---

## 7. Comparing optimisation and ranking approaches

| Approach | Good for | Weakness | Verdict |
|---|---|---|---|
| Weighted scoring | City value, explainable ranking, no data needed | Weights are a judgment call | **Use now** for V |
| Beam search | Large spaces, quick heuristic | Drops good trips, tuning-sensitive | Replace with exact DP at this scale |
| Graph / DP (label-setting with dominance) | Time-dependent routes, exact, deterministic | Needs in-memory data and pruning | **Use** as the core |
| Constraint optimisation (CP-SAT / MIP) | Rich side constraints | Heavier runtime, Python/OR-Tools service | Offline benchmark only, to check DP optimality |
| ML ranking (learning-to-rank) | Personalisation once data exists | Needs thousands of labelled sessions; cannot fix price error | **Later** (§9) |
| Bandits | Exploring diversity with little data | Needs traffic | After ~1,000 searches a month |

---

## 8. Approaches A, B and C

| | A. Keep patching | B. Refactor inside | **C. Separate V2 planner (recommended, kept narrow)** |
|---|---|---|---|
| What | More flags in `generated-tour.js` | Split the files, keep the beam and pool semantics | New `backend/services/domain/planner-v2/` (data loader, DP, scoring, verification planner), behind the same route and response shape |
| Pros | Quick, low risk per change | Cleaner code | Testable from the start, and it fixes the inputs and objective at the root |
| Cons | Complexity keeps growing; AVAILABILITY-004 shows the limits | Keeps the wrong objective and inputs | 4–6 weeks before it can compete; two engines run for a while |
| Risk | Rising | Medium | Medium, controlled by the offline competition |

**My choice as CTO: C.** Reuse everything in the "Keep" column of §2.5. Do not carry the beam, pool, roles, upgrade ladders or variety sampling into V2. A shadow comparison runs on identical scenarios, and V2 takes traffic only when it wins on the acceptance criteria in §11.

---

## 9. Machine learning: what's needed before it pays off

[Fact] Current volume: 86 production searches in 30 days, 3 known users, and 227 analytics search rows (including tests).

**Minimum evidence before training any behaviour model** [Judgment, typical for learning-to-rank]:
- at least 5,000 search sessions with logged impressions (the position and features of each shown trip) and at least 500 positive outcomes (outbound booking click, save, or share);
- data limited to visitors who gave consent;
- a propensity logged for each impression. The existing `poolPropensity` already does this, so keep it.

**Data quality and privacy:**
- separate internal and test traffic with a flag;
- GA4 only for consented visitors (as now);
- keep raw emails out of training tables and join on an internal user ID;
- set a retention policy;
- never feed restricted supplier prices into features.

**Where ML is useful sooner:**
- calibration of flight calendar prices against live (hundreds of points are enough);
- the hotel prior from permitted data;
- a value model trained on pairwise human labels (the founders rating pairs of trips: about 300 judgments give a usable weight fit).

---

## 10. Python or Node.js

| Component | Language | Reason |
|---|---|---|
| Online planner, verification, providers | **Node.js** | Existing tested code, Lambda cold start, shared types with the frontend. DP at this scale is fast in JS. No measured bottleneck justifies a move |
| Calendar collection jobs | Either; prefer **Node** | Reuses `ignav.js` and the quota and usage accounting |
| Analytics, calibration, hotel prior, offline experiments | **Python** | pandas, scikit-learn, LightGBM, notebooks. Already used in `ops/analytics/*.py` |
| CP-SAT optimality benchmark | Python (OR-Tools), offline | Not in the request path |

Vamsi's instinct is right for data science and wrong for the online service. A migration would cost weeks and fix none of the measured problems.

---

## 11. Offline evaluation and acceptance criteria

**Method:**
- identical scenario sets for V1 and V2: Toronto at C$700, 1,000, 1,200, 1,500, 2,000, 3,000, 4,000, 5,000, 6,000 and 10,000, then four more origins; 1–2 adults; 3 seeds;
- scenarios: normal, slow suppliers and timeouts (the harness options added in GV-REC-AVAILABILITY-004);
- the live price profile calibrated from production logs;
- a deterministic replay;
- a repeated-baseline noise floor;
- the hotel "truth" in the harness may use only permitted or synthetic data.

| Metric | Today (evidence) | V2 acceptance |
|---|---|---|
| Non-empty pages, C$1,000+ | Guest prod 75%; offline C$1,000 28% | ≥ 95% where any feasible route exists |
| Non-empty at C$700 | 0% offline | ≥ 70% (Toronto), or an honest "from C$X" message |
| Live pass rate of checked trips | ~1/3 (prod logs) | ≥ 60% |
| Planned vs live price, median absolute error | flights +89% | ≤ 15% |
| Budget violations | 0 | 0 (hard) |
| Member pages with 3 distinct trips (C$2,000+) | 1–1.9 average | average ≥ 2.5 |
| Multi-city share from C$2,000 | ~35–40% offline | ≥ 50% where feasible |
| Layovers 4–24 h | not controlled | 0 |
| Consistency (same inputs, same day) | random | Jaccard ≥ 0.8 |
| p95 latency to first card | ~16 s | ≤ 4 s (progressive), all checks done ≤ 15 s |
| Ignav sends per search | 6–10 | ≤ 10 |
| Supplier compliance | — | Restricted Nuitée paths unused (automated test) |

---

## 12. Worked examples, Toronto (hypothetical, no real prices)

All figures below are **illustrative assumptions** to show the mechanism. They are not quotes.

| Budget | Spendable (90%) | How V2 would proceed | Likely shape |
|---|---|---|---|
| **C$700** | C$630 | The calendar gives every date a 2–4 night trip fits: flight + n × hotel prior (p75) ≤ 630. Candidates: short domestic and US trips, and off-peak sun destinations. Mehdi's example: flight C$455 + 4 nights at ~C$75 = C$755 > 630, so it fails, but 3 nights in a cheaper week might fit. The page shows a live-checked 2–3 night trip if one exists, otherwise "Cancún from about C$800 in mid-January" | 1 city, 2–3 nights |
| **C$1,000** | C$900 | Same, 3–5 nights. More US and Caribbean dates | 1 city |
| **C$1,500** | C$1,350 | Single cities in Europe, Mexico or Central America on cheap calendar dates. Two-city trips where the onward leg is cheap (Mexico City → Guatemala City) | 1–2 cities |
| **C$2,000** | C$1,800 | Two-city trips in Europe and Latin America. Stopover options, e.g. a one-stop itinerary through Lisbon becomes Lisbon (2 nights) + Porto | 2 cities |
| **C$3,000** | C$2,700 | 2–3 cities, longer stays in cities with more to see. Seasonal value pushes, say, Japan in spring if the calendar allows | 2–3 cities |
| **C$5,000** | C$4,500 | 3 cities, long haul, better hotel tier | 3 cities |
| **C$10,000** | C$9,000 | 3–4 cities, premium tier. The value model, not price, decides | 3–4 cities |

Each step: the in-memory calendar and hotel prior produce feasible labels; the DP finds the Pareto front by shape and month; scoring and MMR pick about 6; the verification planner picks the 4–5 with the highest p(pass) × value per send; live checks confirm; the cards update progressively.

---

## 13. Answers to the 15 questions (short form)

1. **The current architecture:** clever and carefully guarded, but built on wrong prices and too many interacting heuristics. The verification session, the evidence discipline and the city data are excellent.
2. **The approach:** the formulation is right; the price inputs and the patching strategy are the mistakes.
3. **CTO priorities:** (a) price truth: the Ignav calendar and a permitted hotel prior; (b) quick fixes for layovers and consistency; (c) the V2 planner competing offline; (d) analytics instrumentation for later learning.
4. **ML:** not now. Use optimisation and weighted scoring.
5. **Mehdi's vision:** achievable for flights. For hotels it depends on securing a permitted price source.
6. **Hotels:** see §6.
7. **Airfare collection:** see §4.
8. **Continue, refactor or rebuild:** a narrow V2 planner (C), reusing the platform.
9. **Stack:** Node and Lambda are fine. Add S3 matrices. DynamoDB is fine for point data, not for scanning 811k fare rows per search. Use Python for offline work.
10. **Holding GlobeVoy back:** variety randomness, 71 `FARE_MAP_*` flags, upgrade ladders, the single-shot 15 s verification policy, and the 4-night minimum plus 1.3 margin plus 10% reserve at low budgets.
11. **Balancing quality, affordability, diversity, latency and API use:** chance-constrained feasibility (affordability), MMR (diversity), the verification planner (API use), progressive delivery (latency).
12. **From scratch:** §1, built calendar-first and probability-aware.
13. **Overlooked risks:**
    - no commission on Ignav booking links;
    - dependence on a single flight supplier for a small start-up;
    - the hotel data licence;
    - too little traffic for any learning;
    - the policy that hides estimates, which may lose users before they see live prices.
14. **Alternatives nobody raised:**
    - the verification-set optimisation (submodular);
    - chance constraints;
    - deterministic MMR in place of randomness;
    - pairwise founder labelling to fit the weights;
    - "price alerts" and saved-budget watches built on the calendar as an engagement hook. [Speculative]
15. **Timeline:** see §14.

---

## 14. Roadmap with task IDs

**Week 1: quick fixes in the current engine, each behind its own flag**

| ID | Task | Expected effect | Test |
|---|---|---|---|
| GV-REC-V2-001 | Read the Ignav flexible-search docs (free); confirm the response fields and terms | De-risks §4 | Doc note |
| GV-REC-V2-002 | **Built in week 1 (`FARE_MAP_LAYOVER_RULE`):** prefer direct flights within 15%; connections under 4 h normal (configurable); 4–24 h rejected; 24 h or more flagged as stopover opportunities; no extra requests | Removes 4–24 h layovers and long journeys | Unit and integration tests; after enabling, count rejected legs and stopover flags in 20+ logged searches |
| GV-REC-V2-003 | Deterministic visitor seed (hash of inputs and day); keep rotation for "Show other trips" | Consistency | Jaccard ≥ 0.8 on repeats |
| GV-REC-V2-004 | Low-budget pilot: 2–3 night minimum below C$1,000; reserve reviewed by the product owners | C$700 to C$1,000 non-empty | Offline harness |
| GV-REC-V2-005 | Business: request written terms from Agoda / Stay22 / Travelpayouts on stored hotel prices; ask Nuitée about price-free outcomes; settle affiliate commission on flights | Unblocks §6 and revenue | Written answers |

**Month 1**

| ID | Task |
|---|---|
| GV-REC-V2-010 | Calendar collector (Toronto first): EventBridge job, Ignav flexible search, raw objects to S3, per-origin matrix builder |
| GV-REC-V2-011 | Calibration report: calendar vs live (from verification traffic already happening) |
| GV-REC-V2-012 | V2 planner prototype, offline: in-memory matrix, DP with dominance, concave stays, chance constraint, MMR |
| GV-REC-V2-013 | Verification planner: p(pass) from calibration, greedy selection per send |
| GV-REC-V2-014 | Harness: V1 vs V2 on identical scenarios, with the metrics in §11 |
| GV-REC-V2-015 | Analytics v2: impressions, positions, outbound clicks, consent flag, internal-traffic flag |

**Month 2–3**

| ID | Task |
|---|---|
| GV-REC-V2-020 | Hotel prior v1 from the permitted source (when one is secured), hierarchical model in Python |
| GV-REC-V2-021 | **Intentional stopovers.** Turn a long connection (24 h or more), or a hub on the way, into a planned stay. The DP adds o→X (n nights)→destination as a candidate. It prices: a hotel in X from the hotel prior; nights from X's own minimum and maximum (Qatar 1–2, a large city more); entry and visa rules for X; the onward flight from the calendar; and the whole trip against the budget. Same-ticket stopovers count as protected only when the airline sells them as one ticket. Separate tickets are shown as two bookings with a clear "connection not protected" warning and extra buffer time. Uses the week-1 `stopoverOpportunities` data to choose which hubs to support first |
| GV-REC-V2-022 | Progressive delivery (pending the product decision on labelled estimates) |
| GV-REC-V2-023 | Shadow mode: V2 runs alongside V1 in production with no user exposure; compare the logs |
| GV-REC-V2-024 | Five Canadian origins in the calendar |
| GV-REC-V2-025 | Founder pairwise labelling tool; fit the value weights |
| GV-REC-V2-030 | Bandit exploration and learning-to-rank: start only once the §9 minimums are met |

**Costs (monthly):**
- Ignav calendar: about US$140 (Toronto) to US$280 (5 origins);
- live verification: about US$0.02 per search;
- S3 and Lambda for jobs: under US$20;
- no new database.

---

## 15. Biggest risks and uncertainties

| Risk | Likelihood | Mitigation |
|---|---|---|
| No permitted hotel price source | Medium | Plan on ranges; tiered honest pricing; keep asking providers |
| The Ignav calendar differs from what is assumed (fields, return vs one-way) | Medium | GV-REC-V2-001 before any build |
| V2 does not beat V1 offline | Medium | Abandon cheaply: it is a prototype with acceptance gates |
| Low traffic hides quality differences | High | Offline replay plus founder labelling; avoid metrics that need volume |
| Revenue: Ignav links without commission | High (fact) | Affiliate decision in week 1 |

---

## References

- Gavalas, Konstantopoulos and Pantziou (2014), *A survey on algorithmic approaches for solving tourist trip design problems*, Journal of Heuristics 20(3): 291–328.
- Gunawan, Lau and Vansteenwegen (2016), *Orienteering problem: a survey of recent variants, solution approaches and applications*, EJOR 255(2). [Survey of 2025 developments](https://arxiv.org/abs/2512.16865)
- [OPLIB: OPTW benchmark definitions](https://www.smu.edu.sg/sites/default/files/archives/unicen/unicen.smu.edu.sg/node/386.html)
- Hu and Song (2022), hotel price prediction with ML vs hedonic models, *Sustainability* 15(1): 617. [IDEAS](https://ideas.repec.org/a/gam/jsusta/v15y2022i1p617-d1019449.html)
- [Hedonic vs neural network hotel pricing, Seville (Booking.com data)](https://hrcak.srce.hr/file/442689)
- [Ignav API documentation (lists Flexible Search)](https://ignav.com/docs)
- Internal: `docs/recs-v2/PRICE_GAP_INVESTIGATION_NOV30.md`, `GV_REC_AVAILABILITY_003.md`, `GV_REC_AVAILABILITY_004.md` (branch `gv-rec-availability-004`), `GV-HOTEL-COMPLIANCE-002.md`.
