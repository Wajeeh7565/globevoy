# GV-AVAILABILITY-002: Availability-First Budget Rescue

Branch `gv-availability-002` (from `main` `ff51223`, which is production V32). Switch `FARE_MAP_AVAILABILITY_FIRST=on`. It needs `FARE_MAP_FALLBACK_TIERS=on` and is off by default. With it off, 176 of 176 offline pages are identical to V32.

## 1. Why V32 still returns empty pages

These findings come from the production analytics exports (`results (4).csv`, `results (5).csv`) and the `gv-verification-invocation` logs for Nov 29–30 (46 searches, 130 live checks). Example: search `s_66b322e6…`, Toronto C$2,500 solo, empty.

| Stage | Finding |
|---|---|
| Estimated pricing | Live flights come back at **1.55× the planned fare** (median; p25 1.32, p75 1.77). The planner's totals are systematically low. |
| Ranking / pool | The pool aims at 80–95% of the budget (`USE_BAND`, `bandFit`), so 125 of 173 checked trips were planned at ≥88% of the protected limit. |
| Pass rate by planned share of the protected limit | Under 70%: 86–93% pass, with almost no price failures. 70–89%: 30–39%. 90% and above: 23%. |
| Live verification | 24% of checks fail the final business/date guard in about 50 ms with no request. They still occupied a slot in the round. |
| Time | Toronto runs under the Toronto policy (15 s deadline). Nuitée takes 5.6 s (median) to 9.8 s (p90). **A guest gets exactly one round.** In the example, the 3-trip round took 12.1 s and the late-start guard correctly refused a second. |
| Eligibility | Domestic single-city trips existed, but V32 ranked them behind every international trip. Mexico City at 50% sat in the pool unchecked. |
| Discovery | The search builds no Canadian multi-city trips from Toronto (tier 3 count is 0 in every run). The shortest trip built was 4 nights. |

## 2. What changed

| Item | Requirement | Where |
|---|---|---|
| Projected live price: flights × 1.5, hotels × 1.1 (`FARE_MAP_RESCUE_FLIGHT_FACTOR` / `_HOTEL_FACTOR`). It orders checks only; the exact 90% gate on live prices still decides. | 1, 6, 7 | `verification-session.js` |
| Rescue set: up to 6 trips from every complete trip found (any tier, shape or length, cheapest variants included) that project to fit. Ranked by confidence (headroom, fewer flights, a real return date), never by budget use. | 2, 3 | `fare-map-optimizer.js` |
| Short-trip rescue pass: if nothing projects to fit, a second search accepts 3-night trips. It is used only if it finds one. Explicit night counts are unchanged. | 5 | `fare-map-optimizer.js` |
| First round: slot 1 is the preferred trip as in V32 (tier order; within a tier, projected-fit first). **Slot 2 is reserved for the most confident affordable trip** of any tier or shape. Slot 3 is the best counterpart. | 4, 1 | `generated-tour.js` |
| Refill: a check that fails while others still run frees its slot at once. It applies the late-start guard, the sends left after in-flight checks, the 8-check limit and the untried-tier rule. | 1 | `generated-tour.js` |
| Member pages: the first batch always holds at least one projected fit. | 1 | `generated-tour.js` |
| Quality after availability: same-tier passes in a round are shown by budget use. A lower-tier pass is still held while preferred trips are being checked (provisional hold). | 8 | `generated-tour.js` |
| Recovery: if every live total was over the gate, `noTrip` names the closest trip priced live in full, with its live total, the amount over, and a suggested budget (`liveOverBudget`). It is not shown as a trip. Otherwise: "search again or try another month". The existing results page renders it. | 10 | `noTripMessage` |
| Worldwide: home country is the departure country. Nothing is hardcoded. | 9 | — |

**Unchanged:** the exact 90% gate, private rooms, date compatibility, the mandatory fee guard, the 20-request cap, the 15 s deadline, Shuffle and analytics, and flight learning (off).

## 3. Offline comparison against V32

**Method:**
- The harness uses a production-calibrated profile (`BENCH_LIVE_PROFILE=prod`, `tests/performance/recommendation-investigation.cjs`).
- **Flights:** live/planned per leg, log-normal, median 1.5, σ 0.22.
- **Hotels:** booked truth × log-normal σ 0.15.
- **Guard:** 24% instant failures.
- **Timing:** measured provider latency and the 15 s deadline, both scaled by 0.4.
- **Runs:** 4 seeds × 15 budgets (C$1,500–10,000) per party. Worldwide: 8 origins × 4 budgets × 2 seeds.
- **Fixtures:** identical for both variants.
- Aggregator: `tests/performance/availability-seeds-aggregate.cjs`.

| Toronto | Solo V32 | Solo new | Couple V32 | Couple new |
|---|---|---|---|---|
| Guest empty | 13.3% | **1.7%** | 28.3% | **1.7%** |
| Empty at C$1,600 / 2,000 / 2,200 / 2,300 / 2,500 / 3,000 | 20.8% | **0%** | 25.0% | **4.2%** |
| Avoidable empty (a projected fit existed) | 8 | 1 | 16 | 1 |
| International multi-city share of cards | 82.7% | 79.7% | 37.2% | 45.8% |
| Domestic share | 7.7% | 3.4% | 7.0% | 23.7% |
| Mean budget use | 75.7% | 73.2% | 80.1% | 74.6% |
| Requests per guest page, mean (max) | 10.3 (17) | 11.9 (17) | 9.4 (17) | 11.0 (15) |
| Page latency median (scaled) | 6.4 s | 6.2 s | 6.3 s | 6.2 s |
| Member cards per search | 1.4 | 2.6 | 1.2 | 2.1 |

| Worldwide | Solo V32 | Solo new | Couple V32 | Couple new |
|---|---|---|---|---|
| Guest empty | 20.3% | 6.3% | 32.8% | 12.5% |
| International multi-city cards | 40 | 45 | 24 | 25 |
| Mean budget use | 72.5% | 67.0% | 76.7% | 65.5% |
| Member-empty pages | 10 | 4 | 21 | 8 |

**Short-trip rescue pass (seed 1):** it rescued Vancouver C$1,500 solo (3 nights, 79%) and New York C$1,500 couple (3 nights, 75%), with no other page changed. Planning took about 0.1 s more on those searches.

Remaining empty pages are almost all searches where **no** trip projects to fit (Vancouver, New York and Sydney at C$1,500–2,000 for couples). The rest are 1–2 seeds where every candidate failed its guard or price.

**Trade-offs:**
- Budget use is 2–11 points lower. The rescue trips are deliberately cheaper (requirement 7).
- Toronto couple C$2,300 shows domestic or short international trips (55–61%) where V32 showed 61–87% international single-city trips on these seeds.
- Two earlier variants were rejected:
  - Confident trips leading the round lost solo C$1,800 multi-city on 4 of 4 seeds.
  - The V32 head without projected-fit ordering lowered couple C$8,000 to 41–44%.

**Checks:** `npm test` passes (86 commands). `npm run test:repo` passes. Four new unit tests in `tests/backend/verification-stage1.test.cjs`: confident slot, refill, recovery wording, and switch-off unchanged.

## 4. Live validation (proposed; needs approval before any provider request)

- **Where:** the private pilot `globevoy-verification-738a98d` on this branch's code, `set-opportunity-pilot.cjs --availability-first`, preflight first (0 sends).
- **Limits:** ≤20 requests per call. Pilot restored to Codex's original afterwards.

| Case | Why |
|---|---|
| `tor-2200-solo-guest` | Production empty case |
| `tor-2500-solo-guest` | Production empty case (`s_66b322e6…`) |
| `tor-2500-couple-guest` | Empty in V31/V32 live validation |
| `tor-1600-couple-guest` | Low-budget couple |
| `tor-3000-solo-member` | Member page: 3 cards and quality after availability |

5 calls, at most 100 requests. **Pass criteria:**
- 0 evidence violations;
- ≤20 requests per call;
- a verified card in at least 4 of 5 calls;
- any empty page carries a recovery message.

## 5. Production release (after validation; needs approval)

1. Merge `gv-availability-002` to `main` with a fast-forward. The workflows only package; none deploys.
2. Deploy V33 dark with code-hash and revision checks. Publish the version.
3. Smoke tests: registry, CORS, site pages, logs.
4. Activate: add `FARE_MAP_AVAILABILITY_FIRST=on` (one key) with a guarded switch, the same pattern as `activate-fallback-tiers.cjs`. Smoke-test again.
5. **Rollback:** remove the one key (immediate), or go back to version 33/32 code.

No frontend deploy is needed: the existing `noTrip` rendering shows the recovery message.
