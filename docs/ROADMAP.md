# GlobeVoy development roadmap (owner decision, 3 December 2026; updated 4 December 2026, after V48)

**Governing specification:** the 3 December 2026 business discussion with Mehdi and the five flight-intelligence research reports of 3 December 2026 (listed at the end of stage 1).

| # | Stage | Status |
|---|---|---|
| 1 | **Complete Hybrid V2 with flight intelligence**: cached fares, Ignav calendars, the approved SerpApi integration and live hotel verification (track A), plus the schedule-backed flight intelligence layer (track B): schedules, frequency and airline diversity, connectivity, long-haul reach, seasonality, dynamic Group 1 gateways and Group 2 destinations, and interest-driven tours, integrated into the V2 optimizer | **In progress, the only active stage** |
| 2 | **Four-option customer psychology strategy**: Maximum Savings, Balanced Experience, Comfort Upgrade and Maximum Adventure, through deterministic multi-objective optimisation and value-based ranking | Planned; not started |
| 3 | **Soft launch and customer data collection**: preferences, chosen experiences, clicks and bookings | Planned |
| 4 | **Bradley–Terry and advanced ML**: learned ranking weights, personalised ranking, preference learning, upgrade prediction | Planned. The only ML before stage 3 data exists is the optional offline Bradley–Terry experiment below |

Work on stages 2–4 does not start until stage 1 is validated. Architecture decisions in stage 1 should leave room for stage 2 without redesign (see the last section).

**Stage 1 is not complete because Ignav and SerpApi work.** Live pricing (track A) decides whether a trip can be offered. The flight intelligence layer (track B) decides which trips are worth considering. Both tracks must meet the exit criteria below.

## Stage 1: Hybrid V2 with flight intelligence (current)

### Track A: pricing and live verification

#### Done
- V2 planner and team-only testing (the owner's account).
- The flight calibration setting (global `travelpayouts-cached:1.89:0.35`, kept for now).
- The V2 live-check lane, hotel prefetch and team deadline (V44).
- Attribution of planned, verified and displayed trips in analytics and logs.
- **Ignav calendar activation (4 December 2026; `docs/releases/GV-IGNAV-CALENDAR-ACTIVATION.md`):**
  - private storage, restricted permissions and the 100-request calendar cap;
  - 90 requests (about US$0.18), giving 30 directed pairs and 2,610 cells for Toronto, December 2026 to February 2027;
  - V2 reads the calendar for the owner's account only (`PLANNER_V2_TEAM_HYBRID`);
  - collection is off again, and no schedule is enabled.
  - Calendar legs are planned at their observed price, without the 1.89 cached-fare calibration.
- **V45 released and validated (4 December 2026; `GV-REC-V2-V45-RELEASE.md`, `GV-REC-V2-V45-VALIDATION.md`):**
  - FIX-3 (verification priority with hotel prefetch, completion factor 0.9), Lambda version 45.
  - Against V44: time-limit outcomes 2 → 0, median latency 26.3 s → 18.5 s, Nuitée timeouts 1 → 0. The searches read no calendar cells (YYZ against YTO storage key).
- **V46 released (4 December 2026):** the calendar origin-key fix (PR #251), Lambda version 46; V45 kept for rollback.
  - Team searches now load the 2,610 Toronto calendar cells, and multi-city trips reach V2's live slots.
  - Validation: `docs/releases/GV-REC-V2-V46-VALIDATION.md`.
- **Offline replay dataset for Codex** (Toronto cached fares and the Ignav calendar; outside Git, no restricted data).
- **SerpApi integration implemented, disabled (PR #248):** fail-closed spending guard, key in Secrets Manager, team only, its own kill switch, provisional calibration, per-leg sources and a bounded SerpApi wait. Brought up to date with main at V48 (`b22992f`): it keeps the date-pass and flight-quality changes, and 113 test commands pass. Not merged into main or activated.
- **V47 released and validated (4 December 2026; `GV-REC-V2-V47-VALIDATION.md`):**
  - FIX-4 (PR #256): Planner V2 and the final itinerary guard share one feasibility policy. Lambda version 47.
  - The first V2 multi-city trip passed every check and was shown: Porto→Madrid at C$3,000.
  - It exposed the 19 h Porto→Madrid leg.
- **V48 released (4 December 2026; `GV-REC-V2-V48-VALIDATION.md`; Lambda version 48, main `e11f3a2`):**
  - **Flight quality (PR #260):** V2 live checks apply the agreed layover rule:
    - at most 1 stop;
    - connections of 4–24 h rejected, and 24 h or more treated as a stopover;
    - a direct flight preferred within 15%.
  - **Validated live:** no shown V2 leg breaks the rule. Porto→Madrid now takes the C$85 nonstop instead of the 19 h connection. Quality cost C$72 on 3 of 14 legs. The current engine is unchanged.
  - **Date-pass reader (PR #257) and its activation step (PR #261):** merged, off by default.
- **Date pass, controlled activation (4 December 2026): rolled back, off.**
  - **Contribution:** 36,998 date-pass rows: intercity and homebound legs from six European cities. Live checks passed: V2 4 of 4 and V1 2 of 2. The V2 multi-city trip Lisbon→Paris was shown at C$3,000 and is the only result the date pass can plausibly have enabled. Fort Lauderdale→Santo Domingo came from V1, and Nashville, Cancun and Fort Lauderdale are single-city trips the date pass cannot affect.
  - **Why it was rolled back:** two documented criteria were not met.
    - No multi-city trip reached a live slot at C$2,500. This was also true without the date pass.
    - The Mexico City first-round check could not be evaluated: the results page's 30-minute failed-route memory skipped it.
  - Re-activation needs owner approval and a clean repeat.

#### Now
- **Destination coverage and diversity:** the milestone below.
- **V2 archive diversity:**
  - The archive keeps the top 400 trips by utility, so three-city trips crowd out two-city trips. At C$3,000, feasible two-city trips fell from 437 to 242 offline (294 to 205 live) when the date pass added three-city trips.
  - **Proposed:** a per-shape and per-route archive quota, measured offline before any live run.
- **Multi-city reach at C$2,500:** no multi-city trip reaches V2's 2 live slots in either V48 phase.
- **Nuitée rate timeouts at 12 s** emptied the V48 C$3,000 page (3 of 8 requests). This is a hotel-provider reliability item, separate from flight quality.
- **Validation method:** clear the results page's failed-route memory, or use a fresh session, between phases. Otherwise one phase's failures are skipped in the next.
- **Owner decision:** the restricted Nuitée Price Index is still on for the current engine's hotel estimates. Turning it off is the owner's call.

#### Then: SerpApi activation
- SerpApi's permission has been granted (owner, 4 December 2026). The written scope still has to be recorded before activation (`docs/releases/GV-SERPAPI-V2-INTEGRATION.md`, section 4).
- **Code:** PR #248 (disabled, current with V48). Activation follows `docs/releases/GV-SERPAPI-V2-ACTIVATION-CHECKLIST.md`, with each step approved.
- **Pilot:** at most 9 requests (about US$0.15), run as its own experiment (PR #262):
  - a matched baseline with SerpApi off, at the same three budgets (C$1,500, C$2,500, C$3,000), on the same code and settings;
  - SerpApi, Ignav and Nuitée spending counted separately.
- **Status:** SerpApi stays disabled until separately approved. No SerpApi request has been made.

### Track B: flight intelligence layer (Mehdi's direction; Codex implements it separately)
**Purpose:** choose trips for what the network and the traveller make possible, not only for cached price. Price stays a constraint and a calibrated estimate: the budget, the protected limit and live verification remain hard rules. The intelligence changes which trips are considered and in what order, never whether a trip fits.

| # | Item | What it delivers | Data | Status |
|---|---|---|---|---|
| B1 | **Flight schedule acquisition** | A dated future-schedule snapshot (routes, operating airlines, weekly frequency, operating days, effective dates) for Toronto and its candidate gateways | A schedule provider (pilot below); cached fares cannot establish schedules | Not started. Pilot proposed for owner approval |
| B2 | **Scheduled frequency and operating-airline diversity** | Weekly departures and the number of operating airlines per route and month | B1. Travelpayouts airline and flight number fields (currently discarded) give a partial airline signal only | Not started; depends on B1 |
| B3 | **Direct and indirect connectivity** | Nonstop reach, one-stop reach through hubs, and connection feasibility per origin and month | B1, plus stops on cached and calendar fares as a fallback | Partial: stops from cached and calendar fares only |
| B4 | **Practical long-haul reach** | Long-haul destinations whose schedule and trip length allow useful time there (minimum nights by flight duration, overnight arrivals) | B1 and B3; the route-feasibility travel-burden rule | Not started. The V46 guard finding shows this rule must be shared by discovery and the final guard |
| B5 | **Seasonal route intelligence** | Which routes operate in which months, and seasonal-only services | B1 snapshots by season; cache and calendar months as a weak proxy | Proxy only (cache and calendar months) |
| B6 | **Dynamic Group 1 gateways and Group 2 destinations** | Origin- and month-specific gateway, anchor and gem roles, replacing static labels | B2–B5, `backend/data/grouped-city-foundation.json`, ground links | Codex investigating; destination admission reviewed (PRs #263, #264) |
| B7 | **Customer-interest-driven tour generation** | Candidate tours built from the traveller's interests (theme scores, extended beyond the current 6 themes) through a gateway to matching secondary cities | `city-intelligence-510c.json`, B6 | Codex investigating |
| B8 | **Integration into the Hybrid V2 optimizer** | B2–B7 as named terms and candidate sources in V2's existing utility and candidate pool; no separate engine and no ML at this stage | V2 optimizer | Not started; Codex's offline benchmark comes first (PR #259) |

**Codex progress (4 December 2026), all offline with no provider spend:**
- **Flight Intelligence 004 (PR #259, in review):** offline flight evidence and a recommendation quality review. It is compatible with V48 and keeps exact upgrade timing.
- **GV-003 winter benchmark:** the priority cells are recorded in the acquisition manifest.
  - The Toronto↔Winnipeg prices are fresh, but their schedule instances are missing.
  - Lisbon→Porto is 4.3 h outside the 72 h benchmark window.
  - Barcelona→Toronto is unconfirmed.
  - Calendar requests return prices only and cannot fill these gaps.
- **Destination coverage (PRs #263 and #264):** a source review of V1 and V2 admission, an offline collector replay and a diversity replay. Claude's production audit is PR #265.
- **OAG data:** it does not go to Claude without written authorization.

**Finding that stands:** every day of all 30 calendar pairs had a price, so the share of priced days cannot measure frequency on busy routes. Frequency (B2) needs schedule data.

#### Schedule data pilot (proposal for owner approval; manual sample taken)
Schedule acquisition is no longer deferred under the no-new-provider-cost assumption. All five reports name a forward schedule snapshot as the single most valuable addition, and low-cost options exist.
- **Proposal:** one month of a low-cost schedule API for Toronto and its candidate gateways, about 30–50 origin-gateway routes, stored as a private snapshot (no per-search calls).
- **AeroDataBox progress (V49):**
  - **Manual sample:** the owner collected Toronto Pearson departures for 12 January 2027 through RapidAPI, with three airport-wide requests. It has 426 records, 123 destination airports, 37 airline identities and 49 countries; 16 records are incomplete, 57 have local-time discrepancies, and 364 have an unknown codeshare status.
  - **Collector:** a provider-independent schedule collection layer with an AeroDataBox adapter, built and tested on mocked responses (V49 task D). It has dry-run mode, a ledger, a spending cap and a kill switch.
  - **Not yet done:** no subscription, collection or AWS upload.
- **Candidates and published prices (reports of 3 December 2026; to be re-checked before purchase):** AeroDataBox (from US$19 a month), Aviationstack (about US$50 a month). OAG's free developer tier (1,000 requests in 30 days) can check accuracy on a sample. OAG and Cirium enterprise feeds are postponed until the pilot shows a need.
- **Spend cap:** at most about US$50 for the pilot month, approved separately; licence terms (internal storage and precomputation) checked before purchase.
- **Measured:** route and frequency coverage against published airline schedules for known routes, and whether gateway and tour candidates improve in the replay benchmark.

#### Sources (governing specification)
- The 3 December 2026 business discussion with Mehdi (owner's records).
- Five research reports of 3 December 2026: GlobeVoy V2 Flight Discovery Architecture; GlobeVoy V2 — Price-Independent Flight Intelligence, Personalized Travel Discovery and Intelligent Tour Optimization (PDF and Markdown editions); GlobeVoy V2 – Flight Intelligence Research Report; Discovering trips beyond the fare cache (research brief).
- The earlier internal gateway audit: `docs/GV-RESEARCH-702F-OPEN-SOURCE-FLIGHT-GATEWAY-AUDIT.md`.

### Milestone V49: data coverage, provider reliability and schedule infrastructure (added after V48)
**Purpose:** close the evidence gaps the V48 audit measured before tuning ranking further. Each item is offline until approved.

| Item | Deliverable | Status |
|---|---|---|
| Ignav calendar coverage | Dry-run manifest for the missing Toronto directions (outbound and return) and strategic intercity routes, with costs, quota reconciliation and refresh needs | Prepared (`feat/v49-calendar-gap-manifest`, #269): 1,106 requests (about US$2.21) give two-way evidence for 207 markets. Execution respects the 60-a-minute guard (23 invocations of 50, over 3 days); a 300-request December option is also prepared. Billing used: 1,211 (US$2.42) on 5 December UTC. The internal billing cap (10,000 = US$20) is above the US$10 dashboard limit; the proposal is 4,750, with a calendar cap of 1,500. Collection needs owner approval |
| Nuitée coverage and reliability | Read-only audit of mapping, supply, estimates and live rates; a fix for the 12 s rate timeouts that emptied the V48 C$3,000 page | Audit done: 467 Price Index summaries are 467 cities, 295 of them eligible, all expiring 2 January 2027 at 04:56 UTC (production retention is the default 35 days; read live 5 December UTC). Fix `NUITEE_RATE_DEADLINE` (provider limit 8 s inside the 12 s client limit; off by default) in review (`feat/v49-nuitee-rate-deadline`); a live check needs approval |
| Flight schedules | AeroDataBox adapter behind a provider-independent schedule layer; pilots of 7 days (Toronto), then about 10 gateways, then up to 100 airports | Built (`feat/v49-schedule-collector`, #271) and validated offline against the owner's three original YYZ responses for 12 January 2027: all ten owner counts reproduced (426 records, 123 destinations, 57 provider local-time errors). Writes Codex's `gv-adb-offline-v1` packet. Pilot 1 = 14 requests. Needs the plan's unit price, written storage terms and approval |
| SerpApi | Nine-request pilot as an isolated experiment with a matched baseline | #248 and #262 current with `main` at V48; guards re-checked; the written permission record awaits the owner. Disabled |
| Codex handoff | Normalized offline evidence with one observation cutoff, labelled missing, stale, estimated or verified | Delivered outside Git (cutoff 4 December 2026 12:00 UTC; no Nuitée data) |

**Exit:** coverage numbers per market agree across the audit, the dataset and the manifest. Each provider's spend is approved before collection.

**Found during V49:**
- **Agoda supply keys (fix in review, #276).** The summary files six eligible markets under a metropolitan or other code: Beijing, Shanghai, Montreal, Reykjavik, Washington and Dakar. The lookup now resolves them by stable city ID.
- **Fare-side city codes (not fixed).** Toronto fares for YUL, DCA, PEK, KEF, HBE and XIY are filed under YMQ, WAS, BJS, REK, ALY and SIA, and are dropped by the market-code lookup. This needs its own change, off by default, with an offline replay.
- **Registry preferred airports.** Some point to closed or non-airline airports (PEK→NAY, DSS→DKR, DTT→DET, BUH→BBU). The calendar plan overrides them; the registry is not changed.

### Milestone: destination coverage and diversity (added 4 December 2026, V48)
**Why:** the production audit (`docs/recs-v2/GV-REC-V2-V48-DESTINATION-COVERAGE-PRODUCTION.md`, PR #265) shows that useful destinations are lost before ranking. It also shows that displayed trips are concentrated: Mexico City was displayed 90 times in 271 Toronto searches. Better pricing and flight intelligence cannot help destinations that never enter the pool.

**Where destinations are lost (Toronto, production):**

| Stage | Loss |
|---|---|
| Registry | 534 estimate-only and 53 gateway-transfer cities; 413 eligible |
| Collector | 163 of 412 eligible markets have no Toronto fare under the market code (154 have no evidence under any code; 9 have fares under an alias or city code that the lookup drops), and nothing is cached after July 2027 |
| Missing return | 44 eligible markets with an outbound fare only (returns are never mirrored) |
| Pool | 72 eligible cities with fares both ways never reached a stored top 20 |
| Verification selection | 84 candidate cities were never checked |
| Live verification | 27 checked cities never passed (mostly the final guard and budget) |

**Work (each item approved separately; no eligibility change yet):**
1. Collector destination list: add the eligible cities with no Toronto fare, and extend the horizon beyond July 2027.
2. Review the 29 dynamic destinations with a return fare and hotel supply, and the 40 estimate-only cities with a return fare, for registry promotion. This needs the production audit and owner approval.
3. V2 archive diversity: a per-shape and per-route quota (see Track A, Now).
4. Verification diversity: route and city novelty in slot selection, so one city does not dominate.
5. Identity: code-based joins use the stable city ID. The registry code YYZ also names Niagara Falls.

**Exit criteria (measured offline with the coverage dataset, then on controlled team searches):**
- Eligible Toronto markets with outbound and return fares: up from 205 of 412 (market-code count; the earlier 201 used a first-match code lookup), with a target set after item 1.
- Distinct cities and routes displayed: reported per budget, and no single city in more than a set share of pages.
- Two-city and single-city trips preserved when three-city trips are added: no strong route lost to the archive cap.
- No eligibility flag or registry row changes without owner approval.

### Exit criteria
Exit criteria are measured on a few controlled team searches, not a synthetic benchmark. The targets are the measurable V2 acceptance targets of the 2 December 2026 proposal (`docs/recs-v2/GV_REC_V2_STRATEGY.md`), kept where they apply to Hybrid V2:

| Metric | Evidence on 2 December | Target |
|---|---|---|
| Non-empty pages, C$1,000+ | Guest prod 75%; offline C$1,000 28% | ≥ 95% where any feasible route exists |
| Non-empty at C$700 | 0% offline | ≥ 70% (Toronto), or an honest "from C$X" message |
| Live pass rate of checked trips | about 1 in 3 | ≥ 60% |
| Planned vs live price, median absolute error | flights +89% | ≤ 15% |
| Budget violations | 0 | 0 (hard) |
| Member pages with 3 distinct trips (C$2,000+) | 1–1.9 average | average ≥ 2.5 |
| Multi-city share from C$2,000 | about 35–40% offline | ≥ 50% where feasible |
| Layovers 4–24 h | not controlled | 0 |
| Consistency (same inputs, same day) | random | Jaccard ≥ 0.8 |
| p95 latency to first card | about 16 s | ≤ 4 s (progressive); all checks done ≤ 15 s |
| Ignav sends per search | 6–10 | ≤ 10 |
| Supplier compliance | — | Restricted Nuitée paths unused (automated test) |

**Track B criteria (flight intelligence):**

| Criterion | Target |
|---|---|
| Schedule coverage | Toronto's candidate gateways covered by a dated schedule snapshot, checked against published airline schedules on a sample |
| Frequency and airline diversity | Taken from schedule data, not from cached-fare counts |
| Gateway and destination roles | Group 1 and Group 2 roles computed per origin and month, not static labels |
| Interest-driven tours | Candidate tours generated from traveller interests and reaching the V2 candidate pool |
| Integration | The signals are named terms in V2's utility and candidate pool, measured in the replay benchmark against price-first discovery |
| Feasibility | Discovery and the final itinerary guard apply the same minimum-night and travel-burden rules |

- **Also required:** provider spend stays within the caps (the Ignav quota caps and the US$10 dashboard limit).
- **Latency:** the 15 s figure assumed progressive delivery. The current page waits for its checks, with a 22 s team deadline, so the latency target is reviewed together with progressive delivery and is not met by raising deadlines.

## Stage 2: four-option customer psychology strategy (future; do not implement yet)
- **Idea:** with Mehdi, based on customer psychology, perceived value, incremental pricing and intelligent upselling. Instead of only the cheapest trip, GlobeVoy shows what extra value the customer's money can unlock.
- **Example:** Toronto, C$1,500 (illustrative prices).

| Experience | Destination | Price | What changes |
|---|---|---:|---|
| Maximum Savings | Lisbon | $1,280 | 5 nights, 3-star hotel, connecting flight |
| Balanced Experience | Lisbon | $1,450 | 6 nights, better-reviewed hotel, shorter layover |
| Comfort Upgrade | Lisbon | $1,620 | 6 nights, 4-star hotel, nonstop flight |
| Maximum Adventure | Lisbon + Madrid | $1,690 | 8 nights, two countries |

- **Dimensions:**
  - layovers and nonstop flights;
  - hotel quality, location and reviews;
  - more days or destinations;
  - baggage and flight comfort;
  - redistributing spend between flights and hotels;
  - meaningful upgrades for small extra cost.
- **Budget flexibility:** only with the customer's explicit consent. The existing rule stands: never silently exceed the budget or relax a requirement.
- **Transparent incremental value:** each option above the cheapest shows what the extra money buys (for example, +C$170 for a nonstop flight and a better-reviewed hotel), so the customer compares options by value.
- **Objective:** customer satisfaction, booking conversion and affiliate revenue, not simply higher spending.
- **Technical principle:**
  - one shared candidate pool, optimised for several objectives;
  - never four independent searches multiplying API cost;
  - live prices already fetched (flights per leg, a hotel request's several offers) are reused across the four experiences.

## Stage 3: soft launch and customer data collection
- Collect preferences, the experience chosen, clicks and bookings in the existing analytics (`GV-ANALYTICS-V1`).
- Each recommendation already records its engine, its planned and live prices, and its ranking.

## Stage 4: Bradley–Terry and advanced ML
- **Bradley–Terry ranking weights** (from the 2 December proposal):
  1. A labelling page shows two trips and asks which is better.
  2. Fit a pairwise logistic model, P(A beats B) = sigmoid(w · (x_A − x_B)), on the trip features V2 already computes (city scores, price fit, travel hours, layovers, backtracking).
  3. Accept it at 75% or more held-out agreement, and also measure how often the labellers agree with each other.
  4. Refine it with customer outcomes only once about 5,000 sessions and 500 positive outcomes exist, corrected for position and propensity.
- **Optional earlier experiment:**
  - Once Hybrid V2 is stable, an **offline** experiment can run before stage 3: Mehdi, Vamsi and Wajeeh label about 100 pairs each, and the team-labelled model is compared with today's hand-set weights.
  - It stays offline: nothing ships to customers from it without stage 3 data and a separate approval.
- **Advanced ML:** personalised ranking, preference learning and upgrade prediction, trained on stage 3 data.
- **Data restrictions stand:** restricted Nuitée data and the Price Index are never used for ML or estimates.

## Design constraints for stage 1 work, so stage 2 needs no redesign
- Keep V2's candidate pool and ranking separable. The four experiences are four objective weightings over the same pool: utility terms for nights, cities, stops and hotel tier already exist.
- Keep per-leg and per-stay live results (alternatives included) in the search's caches, so an upgrade can be priced without a new provider request.
- Keep the discovery signals as separate, named utility terms. "Maximum Adventure" is then mostly a higher weight on multi-city potential, and "Comfort Upgrade" a higher weight on nonstop and hotel tier. Named terms are also the features a Bradley–Terry model would learn weights for.
- Explaining price anomalies (for example a long-haul fare as cheap as a short domestic one) needs booking-scale data, so it belongs to stage 4.
- Keep analytics fields per recommendation (engine, planned, verified, ranking). Stage 2 adds an `experience` field rather than a new schema.
