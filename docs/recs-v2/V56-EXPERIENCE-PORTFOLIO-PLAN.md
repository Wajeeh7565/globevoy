# GlobeVoy — GV-V56 Experience Portfolio Implementation Plan

**Status:** Design & implementation plan only (no V56 runtime code implemented in `GV-V55.1`).  
**Foundation:** Builds directly on deployed V55-R3 (`ad43d5d`), `GV-V55.1` (`feature/gv-v55-1-quality-fixes`), and [`V54-FOUR-OPTION-STRATEGY-DESIGN.md`](./V54-FOUR-OPTION-STRATEGY-DESIGN.md).  
**Product alignment:** Incorporates Mehdi Masoumi's experience-first customer psychology strategy, optional explicit-consent `C$100–C$200` budget flexibility, non-price schedule-driven discovery, and dynamic Group 1 gateway + Group 2 onward destination tour design.

---

## 1. Strategic Shift: From Price-First Filtering to Experience-First Portfolio Design

Traditional flight search starts with the cheapest fares and tries to assemble a vacation afterward. As observed in live GlobeVoy testing (`Toronto C$2,500–C$5,000`), price-first ranking frequently surfaces unambitious, low-utilization single-city fallbacks (e.g., Kingston `C$1,178`, Guadalajara `C$946`, or Fort Lauderdale `C$1,146` against a `C$5,000` budget) while failing to explain what a customer gains by using more of their budget—or by intentionally stretching `C$100–C$200` for a materially better trip.

**GV-V56 adopts a two-stage experience-first design:**
1. **Design practical, interest-matched, hassle-free itineraries first** using non-price travel evidence (flight frequency, airline competition, direct/long-haul reach, seasonal schedule availability, onward connectivity, and comfortable stay durations).
2. **Optimize price, accommodation quality, and budget compliance second** across a **four-option experience portfolio** generated from **one shared candidate and live-verification pool**.

> **Pricing realism rule:** High flight frequency does *not* imply low price (e.g., a long-haul `OPO → YUL` fare at `C$380` vs. a short, high-frequency `YUL → YYZ` fare at `C$375` driven by airline yield/demand). Schedule intelligence discovers *practicality and connectivity*; live Ignav + Nuitée verification and calibrated priors always govern affordability and pricing truth.

---

## 2. The Four-Option Experience Portfolio Contract

| Option ID | User-Facing Label | Core Customer Value | Verified Proof Requirement | Budget Policy |
| --- | --- | --- | --- | --- |
| `maximum-savings` | **Maximum Savings** | Lowest verified live total that still passes full quality, private-room (`>= 7.0`), layover (`< 4h`), stop (`<= 2`), and minimum-stay feasibility guards. | Strictly cheapest live verified total across all displayed in-budget cards (`exactTotal` invariant). | Strictly `<= protectedBudget` (never degraded/unverified). |
| `balanced-experience` | **Balanced Experience** | Best overall experience-to-cost ratio: strong destination appeal, interest match, comfortable stay lengths, convenient flights, and well-rated stays. | Live-verified flights + hotels; avoids mislabeling a low-utilization (`< 45%`) single-card fallback as "Best use of your budget" without richer options or honest fallback copy. | Strictly `<= protectedBudget`. Primary default anchor. |
| `comfort-upgrade` | **Comfort Upgrade** | Measurably smoother, higher-comfort trip relative to Balanced: better-rated/higher-tier hotels, refundable rates, breakfast/board inclusion, nonstop/fewer-stop flights, shorter transit time, or better departure/arrival timing. | **Machine-verified `upgradeEvidence` required:** must prove `>= 1` objective live delta (`ratingDelta >= 0.5`, `gainedRefundableStays >= 1`, `gainedBreakfastStays >= 1`, `stopsReduced >= 1`, or `durationSavedMin >= 90`). Never fabricated; never just "more expensive." | In-budget (`<= protectedBudget`) by default. Optional `+C$100–C$200` stretch shown **only with explicit customer opt-in consent**. |
| `maximum-adventure` | **Maximum Adventure** | More ambitious itinerary relative to Balanced: additional city/country (`+1` destination or multi-country arc), richer cultural/interest diversity, or iconic multi-city route built off a shared Group 1 gateway, with full overnight arrival and stay-burden feasibility. | Live-verified on every leg and stay; must demonstrate concrete itinerary expansion (`+1` city/country, longer useful vacation time, or higher verified destination diversity/interest score) while passing `route-feasibility.evaluateTour`. | In-budget (`<= protectedBudget`) by default. Optional `+C$100–C$200` stretch shown **only with explicit customer opt-in consent**. |

### Illustrative Example (Toronto `C$2,500`, History / Architecture / European Culture)
All four options share the same Group 1 gateway discovery (`YYZ → LIS`) and live verification pool:
- **Maximum Savings (~C\$1,950):** Toronto → Lisbon → Porto → Toronto (verified affordable `>= 7.5` private hotels, compliant connections).
- **Balanced Experience (~C\$2,450):** Toronto → Lisbon → Madrid → Toronto (well-rated central hotels, balanced stay durations, within original `C$2,500` budget).
- **Comfort Upgrade (~C\$2,600 — *explicit +C\$100 opt-in*):** Toronto → Lisbon → Madrid → Toronto with verified `+0.9` hotel rating, refundable rooms, breakfast included, and nonstop/shorter flights (exact `upgradeEvidence` delta displayed).
- **Maximum Adventure (~C\$2,700 — *explicit +C\$200 opt-in*):** Toronto → Lisbon → Madrid → Barcelona → Toronto adding a 3rd iconic city with verified flights, hotels, and compliant minimum stays.

---

## 3. Explicit Customer Consent UX for Optional Budget Flexibility (`C$100–C$200`)

1. **Zero silent budget overruns:** Every trip shown by default MUST strictly satisfy the customer's entered budget and protected-reserve guard (`liveTotal <= protectedBudget`).
2. **Explicit opt-in control:**
   - Query parameter / UI control: `budgetFlexOptIn=false` (default) with explicit customer-controlled toggle or chip (e.g., *"Show verified Comfort & Adventure upgrades up to +C\$200?"*, selectable `C$0 / +C$100 / +C$200` scaled cleanly by currency and budget band, e.g., `min(200 CAD, 15% of budget)`).
   - Separate badge & value breakdown: any opted-in card displays **`+C$150 above your C$2,500 budget`** alongside the exact verified delta list from `upgradeEvidence` (e.g., *"+0.9 hotel rating · Free cancellation · Breakfast included · 2h 15m shorter flights"* or *"+1 destination: Barcelona (3 usable nights)"*).
3. **Fail-closed honesty:** If live verification finds no genuinely upgraded Comfort or Adventure itinerary with verifiable value deltas, the slot omits the stretch offer or falls back to a distinct in-budget verified trip rather than padding price.

---

## 4. Single Shared Candidate & Verification Pool Architecture

Running 4 separate pipelines would multiply Ignav requests by ~4× and breach our `670/day` and `4,750/month` caps. GV-V56 reuses **one** Planner V2 DP pass and **one** verification session:

```
Customer Query (origin, budget, currency, dates, party, interests, optional budgetFlex)
        │
        ▼
[1] Schedule & Gateway Intelligence (Non-Price Discovery — AeroDataBox 6-Month Derived Index)
    ├── Identify dynamic Group 1 Gateways for (origin, travel window):
    │     frequency, multi-airline competition, direct/long-haul range, onward hub degree
    └── Expand Group 2 Onward Destinations from each Group 1 Gateway:
          interest/vibe match, onward flight/rail links, seasonal suitability
        │
        ▼
[2] Single Planner V2 Pareto Archive (planner-core.js + candidate-archive.js)
    ├── Price candidate arcs with calibrated Ignav calendar + AWS PI#city/MEM#hotel priors
    ├── Preserve full archive across 1–3 cities, budget/standard/comfort tiers, and dates
    └── Select 4 role queues from the SAME archive, prioritizing shared outbound legs:
          • Savings queue (lowest p50Usd, high pWithinLimit)
          • Balanced queue (top experience-to-cost MMR)
          • Comfort queue (same routes w/ comfort tier, nonstop legs, daytime timing)
          • Adventure queue (shared Group 1 gateway + extra Group 2 city/country)
        │
        ▼
[3] Single Shared Live Verification Session (verification-session.js + caches)
    ├── Arrival-aware Nuitée prefetch (GV-V55.1) — eliminates transatlantic Stop-0 misses
    ├── Ignav fare cache (`ignav-fare-cache.js`):
    │     • Coalesces shared outbound leg (`YYZ → LIS`) across Balanced / Comfort / Adventure
    │     • Retains BOTH cheapest compliant offer AND fastest/nonstop offer from 1 API call
    ├── Nuitée rate cache (`nuitee-live-stays.js` `rateCache`):
    │     • 1 call returns up to 20 ranked hotels per stay
    │     • Reused at 0 extra API calls for Savings (cheapest >=7.0), Balanced, & Comfort Upgrade
    └── Baseline & Delta Ledger (GV-V55.1 `originalVerifiedBaseline` + `upgradeEvidence`)
        │
        ▼
[4] Post-Verification Portfolio Assembly & Role Invariant Guard
    ├── Assign Savings / Balanced / Comfort / Adventure on FINAL verified live totals
    ├── Enforce strict cheapest invariant on Maximum Savings
    ├── Enforce verified `upgradeEvidence` gate on Comfort Upgrade & Maximum Adventure
    ├── Enforce cross-engine / cross-card destination diversity
    └── Enforce strict budget compliance (in-budget vs. explicit-consent flex separation)
```

### API Efficiency Math (Why 4 Options Cost No More Than 2–3 Today)
- **Baseline Balanced trip** (`YYZ → LIS → MAD → YYZ`): `3` Ignav + `2` Nuitée (with V55.1 arrival-aware prefetch = `0` Stop-0 misses).
- **Comfort Upgrade** on the *same* `LIS → MAD` route: **`0` extra Ignav** (selects nonstop/faster offer from the same Ignav response) + **`0` extra Nuitée** (selects higher-rating/refundable/breakfast hotel from the same 20-hotel `rateCache` reply!).
- **Maximum Savings** variant: either **`0` extra calls** (`originalVerifiedBaseline` before hotel upgrade on the same route, if distinct) OR `2` Ignav + `1` Nuitée for a cheaper distinct route (e.g., `YYZ → LIS → OPO → YYZ` reusing `YYZ → LIS` = only **`2` marginal Ignav** + `1` Nuitée!).
- **Maximum Adventure** (`YYZ → LIS → MAD → BCN → YYZ`): reuses `YYZ → LIS` and `LIS → MAD` from `ignav-fare-cache` + Lisbon/Madrid stays from `rateCache` = only **`2` marginal Ignav** (`MAD → BCN`, `BCN → YYZ`) + **`1` marginal Nuitée** (`BCN`)!
- **Total for a 4-option European portfolio:** **`7–9` Ignav + `4–5` Nuitée = `11–14` total sends** (well inside the `20`-send verification budget, leaving headroom for retries!).

---

## 5. Dynamic Group 1 Gateways & Group 2 Destinations (AeroDataBox Integration)

To deliver Mehdi's non-price discovery vision safely without violating provider retention or quota rules:

1. **Dynamic Group 1 Gateway Classifier (`backend/services/domain/schedules/gateway-classifier.js`, new in V56.3):**
   - Inputs: date-matched monthly AeroDataBox derived dataset (`schemaVersion >= 2`, finite future `expiresAt`, zero raw packets, validated by `validateDerivedDataset`) for the user's departure metro and travel month(s).
   - Computes per-destination **Gateway Score** strictly from non-price schedule statistics:
     - Daily departure frequency from origin (`dailyFlights`),
     - Airline competition (`uniqueCarriers` — multi-carrier routes reduce single-carrier monopoly risk),
     - Direct vs. indirect reach & long-haul range bucket (distinguishing regional hops from flagship long-haul gateways like `YYZ → LIS / MAD / LHR / CDG / FCO`),
     - Onward connectivity degree (number of frequent Group 2 onward links departing that gateway in the same month),
     - Seasonal operating continuity (month-matched active service — January observations NEVER leak into June).
   - **Neutrality invariant:** Airports or months absent from the derived schedule dataset receive `gatewayEvidence: 'unknown'` and stay fully eligible through existing calendar/cached pricing paths.

2. **Group 2 Onward Destination Builder (`planner-v2/planner-core.js` extension in V56.3):**
   - After crossing the first long-distance flight into a Group 1 gateway `G1`, expand onward candidates `G2` (and `G3` for Adventure / higher budgets) using:
     - Customer interest/vibe overlap (`vibes` / theme tags from destination metadata),
     - Onward transport practicality (short direct flight `< 3.5h` or high-frequency regional rail/ground link),
     - Geographic non-backtracking & open-jaw return feasibility (`G2 → Origin` or `G3 → Origin`),
     - Stay-burden feasibility (`stay-burden.js` overnight offset + usable destination hours).
   - Only *after* building practical `Origin → G1 → G2 (→ G3) → Origin` tour families does Planner V2 apply calibrated flight/hotel cost distributions and budget constraints.

---

## 6. High-Budget & Boundary Hardening (Incorporating `C$5,000` Incident Findings)

Live production telemetry on `s_3b1db23c679575dfc6ce15a1` (`Toronto C$5,000`, Dec 9 2026) exposed four boundary defects that V56 (and an immediate V55.2 pre-activation patch) must close before wide rollout:

1. **Remove the `C$4,000` Toronto pilot cliff (`verification-session.js:72`):**
   - Today `torontoPolicy` returns `null` above `C$4,000`, which unexpectedly disables `lead` pacing (`spare` jumps from `0` to `2`, allowing Round 1 to commit `20/20` sends with zero reserve), turns OFF `requirePrivateRoom`, and disables fallback tier reservation.
   - **Fix:** Replace the hard `C$4,000` cutoff with consistent send-reserve admission (`admit()` reserves `>= 2` sends when `hotelPrefetch` is enabled or caps Round 1 width at `3` candidates until at least 1 trip passes) and enforce `requirePrivateRoom` at *all* budgets.
2. **Prevent Planner V2 search-deadline truncation at high budgets (`C$5,000+`):**
   - At `C$5,000`, 3-city combinations exploded (`974` found), causing `planner-core.js` to hit its deadline after only `80/324` cities and fall back to a `4n` Fort Lauderdale cheap-anchor at V2 Rank #2.
   - **Fix:** Bound 3-city expansion to top Group 1 gateways + top-ranked onward pairs (preventing combinatorial blowup) and scale V2's cheap-anchor minimum stay/value floor with budget so a `C$5,000` search does not rank a `22.9%`-utilization 4-night domestic/near-border hop ahead of viable international multi-city options.
3. **Honest single-card fallback labeling:**
   - When only 1 verified trip survives and uses `< 45%` of the customer's budget (e.g., `22.9%` on `C$5,000`), do not label it *"Best use of your budget"* — label it accurately (e.g., *"Lowest cost"* / *"Available trip within budget"*) and trigger one bounded retry or offer an honest refinement prompt.
4. **Retain Ignav multi-offer alternatives in `ignav-live-fares.js`:**
   - Store the top compliant fastest/nonstop offer alongside the cheapest compliant offer in the existing `ignav-fare-cache` entry so V56 Comfort Upgrade can price faster flights with **0 extra Ignav requests**.

---

## 7. Phased Rollout Plan, Feature Flags, and Acceptance Gates

All V56 work remains strictly behind default-off, team-scoped feature flags until every acceptance gate passes offline and in authenticated team testing.

| Phase | Scope | Flag (Default `off`) | Key Files | Acceptance Gates |
| --- | --- | --- | --- | --- |
| **V56.0** *(Pre-req)* | High-budget boundary & admission reserve fix (`> C$4,000` parity, private-room enforcement, Round 1 send reserve, honest single-card low-utilization label, V2 high-budget 3-city pruning). | `PLANNER_V2_QUALITY_V55` / `FARE_MAP_ADMISSION_RESERVE` (team-scoped) | `verification-session.js`, `generated-tour.js`, `planner-core.js` | Offline replay of `C$5,000` Toronto yields `>= 2` verified European multi-city options inside `<= 20` sends; `0` budget/private-room violations; `DEFAULT_OFF_DIGEST` unchanged. |
| **V56.1** | **Shared-Cache 4-Option Extraction (Zero Marginal API Cost):** retain fastest/nonstop Ignav offer in `ignav-fare-cache`, extract `maximum-savings`, `balanced-experience`, `comfort-upgrade` (with verified `upgradeEvidence`), and in-budget `maximum-adventure` from one verification session. | `EXPERIENCE_PORTFOLIO_V56=off\|shadow\|on` (team-scoped) | `ignav-live-fares.js`, `generated-tour.js`, `v2-optimizer.js`, `analytics-v1.js` | `100%` of Comfort Upgrade cards carry verified `upgradeEvidence`; Savings strictly cheapest; member Ignav `<= 9/search`; `0` unconsented budget violations. |
| **V56.2** | **Explicit-Consent Budget Flexibility (`+C$100–C$200`) + 4-Card UI:** add opt-in `budgetFlexAmount` parameter, frontend 4-option portfolio tabs, explicit consent toggle, and side-by-side verified value-delta chips. | `EXPERIENCE_PORTFOLIO_FLEX_V56=off\|on` (team-scoped) + frontend flag | `generated-tour.js`, frontend search/results components, `analytics-v1.js` | Default `budgetFlexOptIn=false` enforces `0` over-budget cards; opt-in cards explicitly display delta cost + verified value proof; full Playwright browser regression green. |
| **V56.3** | **Non-Price Schedule Discovery (Group 1 Gateways + Group 2 Onward Chains):** collect validated 6-month representative AeroDataBox schedule dataset (starting with 2-airport pilot), compute dynamic Group 1 gateways & interest-matched Group 2 arcs, benchmark in shadow mode before active promotion. | `GATEWAY_DISCOVERY_V56=off\|shadow\|on` (team-scoped) | `ops/schedules/collect-schedules.cjs`, `schedules/gateway-classifier.js`, `planner-core.js` | `validateDerivedDataset` 100% pass (zero raw packets retained >7d); unknown months remain neutral; matched replay shows higher multi-city verification success and destination diversity without increasing Ignav sends. |

### Rollback & Safety Guarantees
- Every flag defaults to `off` and preserves byte-for-byte `DEFAULT_OFF_DIGEST` parity on public V1 traffic.
- No new AWS infrastructure, DynamoDB tables, IAM changes, or quota increases are required for V56.0–V56.2.
- All four options share the existing `globevoy-ignav-control` durable quota ledger (`670/day`, `4,750/month`) and `FARE_MAP_VERIFICATION_BUDGET=20` per-search cap.
- Rollback of any phase is a single Lambda environment flag toggle (or verified Lambda version rollback) with zero schema migration risk.
