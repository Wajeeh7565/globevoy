# GlobeVoy development roadmap (owner decision, 3 December 2026)

| # | Stage | Status |
|---|---|---|
| 1 | **Complete and validate Hybrid V2**: cached fares, Ignav calendars, SerpApi (after SerpApi's written permission) and live hotel verification | **In progress, the only active stage** |
| 2 | **Business strategy**: four experiences (Maximum Savings, Balanced Experience, Comfort Upgrade, Maximum Adventure) through deterministic multi-objective optimisation and value-based ranking | Planned; not started |
| 3 | **Soft launch**: collect customer preference and booking data | Planned |
| 4 | **ML personalisation**: personalised ranking, preference learning, upgrade prediction | Planned; no ML before stage 3 data exists |

Work on stages 2–4 does not start until stage 1 is validated. Architecture decisions in stage 1 should leave room for stage 2 without redesign (see the last section).

## Stage 1: Hybrid V2 (current)
- **Done:**
  - V2 planner;
  - team-only testing;
  - flight calibration setting;
  - the V2 live-check lane, hotel prefetch and team deadline (V44);
  - attribution of planned, verified and displayed trips in analytics and logs.
- **Now:** Ignav calendar storage, the purpose cap (100) and two small collection runs (`docs/releases/GV-IGNAV-CALENDAR-ACTIVATION.md`). Then calendar prices in V2 for the owner's account (`PLANNER_V2_TEAM_HYBRID`).
- **Then:** SerpApi, once written permission is given (`docs/releases/GV-REC-V2-HYBRID-ACTIVATION.md`, step 5).
- **Exit criteria, measured on a few controlled team searches, not a synthetic benchmark:**
  - V2's trips pass the live check at a useful rate;
  - multi-city trips become feasible where calendar prices exist;
  - planned and live prices agree within the calibration's spread;
  - latency stays within the page's limit;
  - provider spend stays within the caps.

## Stage 2: business strategy (future; do not implement yet)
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

## Stage 3: soft launch
- Collect preferences, the experience chosen, clicks and bookings in the existing analytics (`GV-ANALYTICS-V1`). Each recommendation now records its engine, planned and live prices, and ranking.

## Stage 4: ML personalisation
- **Scope:** personalised ranking, preference learning and upgrade prediction, trained on stage 3 data.
- **Data restrictions stand:** restricted Nuitée data and the Price Index are never used for ML or estimates.

## Design constraints for stage 1 work, so stage 2 needs no redesign
- Keep V2's candidate pool and ranking separable. The four experiences are four objective weightings over the same pool: utility terms for nights, cities, stops and hotel tier already exist.
- Keep per-leg and per-stay live results (alternatives included) in the search's caches, so an upgrade can be priced without a new provider request.
- Keep analytics fields per recommendation (engine, planned, verified, ranking). Stage 2 adds an `experience` field rather than a new schema.
