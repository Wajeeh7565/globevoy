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

## 6. Live validation result (Nov 30, 2026, ~23:30 UTC): PASS, 5 of 5

- **Setup:** private pilot on code `hGND1sJ2…` (branch `3aec543`). Settings: `FARE_MAP_AVAILABILITY_FIRST=on`, tiers on, fee guard on, 20 requests per call. Preflight: 0 sends, catalogue present.
- **Usage:** 5 invocations, **47 of 100 approved requests**: Ignav 30, all HTTP 200; Nuitée 17.
- **Evidence:** 0 violations. Every leg live with an exact date, every room private, fees counted, and every total within the 90% gate. Ledger: `.cache/live-validation-avail2-*`.

| Case | Result | Requests |
|---|---|---|
| C$2,200 solo guest | Halifax, 5 nights, C$848.41 against the C$1,980 limit. 5 checks inside one 15 s window: failed slots were refilled. | 15 |
| C$2,500 solo guest (production empty `s_66b322e6…`) | Las Vegas → Dallas, C$1,584.06 against C$2,250. Catalogue used. | 9 |
| C$2,500 couple guest (empty in V31/V32 live) | Nashville, 4 nights, C$1,773.50 against C$2,250 (fees C$14.25 counted) | 9 |
| C$1,600 couple guest | Halifax, 5 nights, C$1,293.22 against C$1,440 | 7 |
| C$3,000 solo member | Best Use: Lisbon → Cairo, C$2,388.25 (88% of the limit). Lowest Cost: Halifax, C$848.41. Something Different: Las Vegas → Dallas, C$1,447.49. | 7 |

**Confirmations requested:**
- **Rescue candidates survive pool construction:** a domestic one (Halifax) and international ones (Nashville; Las Vegas → Dallas) were checked and shown.
- **Fast failures release slots:** 5 checks ran inside one round's window in the C$2,200 case. This is also covered by a unit test.
- **Shorter vacations respect preferences:** the 3-night pass runs only for flexible searches (no explicit nights) and only when nothing else projects to fit. It was not needed in these 5 calls.
- **Over-budget alternatives are separate:** they appear only in `noTrip.liveOverBudget` on an empty page, never as a card. This was not triggered live (5 of 5 verified) and is covered by a unit test.
- **Higher-budget suggestions include the 10% reserve:** `suggestedBudget = ceil(liveTotal / 0.9 / 50) × 50`.

**Honest note:** the C$2,200 solo guest received a C$848 trip, 43% of the entered budget. This is the availability-first trade-off: no preferred trip passed inside the window.

**Pilot:** restored to Codex's original (`6KssWzzI…`), disarmed, with tiers and availability-first removed.

## 7. Production release (Nov 30, 2026, ~23:45 UTC): ACTIVE

| Step | Result |
|---|---|
| `main` | Fast-forwarded to `0274a5e`. Workflows only package; none deploys. |
| V34 dark | Code `6UlPyUcF5dw54tFA/oPQYCfe5/6GkKUTJcyfBzDupv4=`, identical to the pilot-tested package apart from `launch-manifest.json`. **Version 34** (availability first off). Smoke: registry 200, CORS 204 ×2, `/` and `/results.html` 200, 0 log errors. |
| Activation | `ops/opportunities/activate-availability-first.cjs --activate` (code-hash and revision guarded; requires tiers, Stage 1, 20 requests and the fee guard). Changed keys: `FARE_MAP_AVAILABILITY_FIRST=on` only. Flight learning and automatic builds unset. |
| After activation | Registry 200, CORS 204 ×2, `/`, `/results.html`, `/index.html`, `/release-manifest.json`, `/scripts/trip-search.js` all 200, 0 log errors. Published as **version 35**. Frontend unchanged. |

**Rollback:**
- Immediate: `node ops/opportunities/activate-availability-first.cjs --deactivate --expected-code 6UlPyUcF… --approved`.
- Code: version 33 (V32 with tiers on) with `.cache/prod-rollback/latest-config-before-v34.json`, or versions 31, 30 and 28.
