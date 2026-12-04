# GlobeVoy development roadmap (owner decision, 3 December 2026; updated 4 December 2026)

| # | Stage | Status |
|---|---|---|
| 1 | **Complete Hybrid V2**: cached fares, Ignav calendars, Mehdi's discovery intelligence, the approved SerpApi integration and live hotel verification | **In progress, the only active stage** |
| 2 | **Four-option customer psychology strategy**: Maximum Savings, Balanced Experience, Comfort Upgrade and Maximum Adventure, through deterministic multi-objective optimisation and value-based ranking | Planned; not started |
| 3 | **Soft launch and customer data collection**: preferences, chosen experiences, clicks and bookings | Planned |
| 4 | **Bradley–Terry and advanced ML**: learned ranking weights, personalised ranking, preference learning, upgrade prediction | Planned. The only ML before stage 3 data exists is the optional offline Bradley–Terry experiment below |

Work on stages 2–4 does not start until stage 1 is validated. Architecture decisions in stage 1 should leave room for stage 2 without redesign (see the last section).

## Stage 1: Hybrid V2 (current)

### Done
- V2 planner and team-only testing (the owner's account).
- The flight calibration setting (global `travelpayouts-cached:1.89:0.35`, kept for now).
- The V2 live-check lane, hotel prefetch and team deadline (V44).
- Attribution of planned, verified and displayed trips in analytics and logs.
- **Ignav calendar activation (4 December 2026; `docs/releases/GV-IGNAV-CALENDAR-ACTIVATION.md`):**
  - private storage, restricted permissions and the 100-request calendar cap;
  - 90 requests (about US$0.18), giving 30 directed pairs and 2,610 cells for Toronto, December 2026 to February 2027;
  - V2 reads the calendar for the owner's account only (`PLANNER_V2_TEAM_HYBRID`);
  - collection is off again, and no schedule is enabled.
- **Effect seen offline:**
  - With the calendar, budget-feasible multi-city trips appear at C$2,500 and C$3,000. Toronto at C$3,000 has 287 two-city and 176 three-city trips, against 0 three-city trips before.
  - Calendar legs are planned at their observed price, without the 1.89 cached-fare calibration.
- **V45 released (4 December 2026; `docs/releases/GV-REC-V2-V45-RELEASE.md`):**
  - GV-REC-V2-HANDS-ON-FIX-3 (verification priority with hotel prefetch, completion factor 0.9) is merged and published as Lambda version 45; V44 (version 44) is kept for rollback.
- **V45 controlled validation (4 December 2026; `docs/releases/GV-REC-V2-V45-VALIDATION.md`):**
  - 22 of the 40 approved Ignav requests used.
  - Two V2 team searches against V44: time-limit outcomes 2 → 0, median latency 26.3 s → 18.5 s, Nuitée timeouts 1 → 0.
  - Multi-city in V2 slots stayed at 0 of 4. The searches read **no calendar cells** (a storage-key mismatch, YYZ against YTO), and an offline replay shows this, not the 0.9 factor, kept multi-city trips out. The 0.9 factor is kept.
  - The C$1,500 search ran without the team opt-in and so did not use V2.
- **Offline replay dataset for Codex** (Toronto cached fares and the Ignav calendar; outside Git, no restricted data).
- **SerpApi integration implemented, disabled (PR #248):** fail-closed spending guard, key in Secrets Manager, team only, its own kill switch, provisional calibration, per-leg sources and a bounded SerpApi wait. Not merged or activated.

### Now
- **Calendar origin-key fix** (`fix/calendar-origin-key`, offline): team searches read the stored Toronto matrix. After approval: deploy, then repeat the C$2,500 and C$3,000 team searches to measure the calendar effect live.
- The restricted Nuitée Price Index is still on for the current engine's hotel estimates. Turning it off is an owner decision.

### Then: Mehdi's discovery intelligence (no new provider cost)
This is the decision of 4 December 2026, after the owner, Mehdi and three AI research reports discussed price-independent flight intelligence.
- **Purpose:** choose trips for what they offer, not only for price. This also targets V2's single-city bias.
- **Codex** is investigating destination discovery, city intelligence, dynamic gateway selection and candidate generation, separately from the V2 verification work.
- **Signals:**
  - **Connectivity:** nonstop or not, from the stops on cached and calendar fares.
  - **Frequency.** Finding from the calendar activation: every day of all 30 collected pairs had a price. On busy routes, the share of priced days therefore cannot establish how often a route flies. Frequency needs a different source, such as schedule data (a later purchase decision) or a better proxy; until then it is not used as a signal.
  - **Seasonality:** the months a route appears in the cache and the calendar.
  - **Multi-city potential:** how many good nearby cities a gateway reaches in our data (Group 1 gateways leading to Group 2 gems).
  - **Destination interest:** the theme scores and gateway strength in `backend/data/grouped-city-foundation.json`.
- **Implementation:** these become terms in V2's existing utility. There is no separate engine and no ML at this stage.
- **Price is not ignored:** the budget, the protected limit and live verification stay hard rules. The signals change which trips are considered and in what order, never whether a trip fits.

### Then: SerpApi activation
- SerpApi's permission has been granted (owner, 4 December 2026). The written scope still has to be recorded before activation (`docs/releases/GV-SERPAPI-V2-INTEGRATION.md`, section 4).
- Code: PR #248 (disabled). Activation follows `docs/releases/GV-SERPAPI-V2-ACTIVATION-CHECKLIST.md`, each step approved; test budget at most 9 requests (about US$0.15).
- Best measured after the calendar fix, so calendar and SerpApi effects can be separated.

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
