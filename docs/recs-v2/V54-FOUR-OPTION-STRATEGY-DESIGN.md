# GlobeVoy — Mehdi's Four-Option Experience Strategy (Implementation Design)

**Status:** Design ready for post-Hybrid-V2 rollout (does not delay or destabilize the V54 Hybrid V2 RC).
**Foundation:** Builds directly on Hybrid V2 (`planner-v2/planner-core.js`, `ranking.js`, `verification-planner.js`, `generated-tour.js`) and shared per-search live quote caches (`ignav-fare-cache.js` + `nuitee-live-stays.js` `rateCache`).

---

## 1. Product Contract: Four Experience-First Options

| Option ID | User-Facing Label | Selection Objective | Strict Evidence & Budget Guard |
| --- | --- | --- | --- |
| `maximum-savings` | **Maximum Savings** | Lowest verified live total that still satisfies quality, minimum stay, and feasibility guards (`route-feasibility.evaluateTour`, layover `< 4 h`, `maxStops <= 2`, private room `>= 7.0` rating). | Strictly `liveTotal <= protectedBudget`. Never shows degraded/unverified fallback to artificially lower price. |
| `balanced-experience` | **Balanced Experience** | Highest overall V2 experience score (`ranking.js`: destination attractiveness, hotel quality, stay balance, flight convenience, preference match, and 75–90% spendable utilization with uncertainty headroom). | Strictly `liveTotal <= protectedBudget`. Primary default card. |
| `comfort-upgrade` | **Comfort Upgrade** | Verified improvement relative to `balanced-experience` on **at least one objective axis**: (a) fewer flight stops or ≥ 90 min shorter total flight duration, (b) higher Nuitée hotel star/review tier or refundable rate (`refundableTag !== 'NRFN'`), or (c) better local departure/arrival timing (no red-eye/pre-6am). | **Never fabricated:** only shown if live Ignav/Nuitée quotes confirm a concrete measurable upgrade over Balanced. Within original protected budget by default; optional modest budget stretch (e.g. +10–15%) offered **only behind explicit user consent UI**, never silently. |
| `maximum-adventure` | **Maximum Adventure** | Higher destination ambition relative to Balanced: more countries/cities (`cityCount >= 2` or `+1` city), further/international multi-city arc, or stronger theme/novelty score, while still passing full overnight arrival & stay-burden feasibility. | Strictly `liveTotal <= protectedBudget` unless explicit consent opt-in. Must pass full Ignav + Nuitée live verification on every leg and stop. |

---

## 2. Shared Single-Pipeline Architecture (Zero 4× API Multiplication)

Rather than executing four independent recommendation pipelines (which would multiply Ignav requests by ~4×), all four options share **one** Hybrid V2 DP pass and **one** verification session:

1. **Single Pareto DP Pass (`planner-core.js` + `candidate-archive.js`):**
   - Retain a single bounded archive of feasible, guard-checked complete trips spanning 1–3 cities, multiple stay tiers (`budget`, `standard`, `comfort`), and multiple departure dates.
   - Partition/tag top candidates from the **same** archive using four deterministic role scorers (zero extra DynamoDB reads):
     - `savingsCandidates`: lowest `p50Usd` with `pWithinLimit >= 0.85` and `feasibility.ok`.
     - `balancedCandidates`: top `ranking.rank()` MMR pool (`v54Quality=on`).
     - `comfortCandidates`: same routes as Balanced with `tier='comfort'` / nonstop legs (`stops === 0`) / daytime AeroDataBox timing, plus nearby high-hotel-quality routes.
     - `adventureCandidates`: highest `countries + size + attractiveness + novelty` multi-city routes with `pWithinLimit >= 0.70`.
2. **Shared Live Verification Pool (`verification-planner.js` + `generated-tour.js`):**
   - `ignav-fare-cache.js` coalesces identical `(from, to, date, cabin, party)` one-way Ignav lookups across all four option candidates.
   - `nuitee-live-stays.js` (`rateCache`) already returns up to 20 ranked hotels per `(city, checkin, checkout, occupancy)` in a **single** Nuitée call. Therefore:
     - `maximum-savings` selects the cheapest verified `>= 7.0` private room from `rateCache`.
     - `balanced-experience` selects the value-balanced room from the **exact same** `rateCache` reply (0 extra Nuitée calls!).
     - `comfort-upgrade` selects a verified higher-tier / refundable / higher-rated room from the **exact same** `rateCache` reply (0 extra Nuitée calls!) or a nonstop Ignav flight offer from the **exact same** Ignav one-way search response (0 extra Ignav calls!).
   - **Expected API footprint:** 6–9 Ignav requests total for all 4 options combined (vs ~11–15 today for 2–3 member trips), because `comfort-upgrade` frequently reuses Balanced's verified flight legs and hotel rate response, and `adventure` can share Balanced's outbound hub leg!
3. **Post-Verification Comparative Proof (`comfort-upgrade` & `maximum-adventure`):**
   - Before emitting a `comfort-upgrade` card, a deterministic `verifyUpgradeDelta(balanced, candidate)` function checks live evidence and attaches machine-readable `upgradeProof: { stopsReduced, durationSavedMin, hotelRatingDelta, refundableGain }`. If no objective delta exists, the slot degrades gracefully (omitted or shows a distinct verified option without claiming "Comfort Upgrade").
   - Any optional budget-stretch suggestion (`+10%` / `+15%`) is surfaced only as an interactive consent button ("Explore Comfort Upgrade with +10% budget"), never mixed into the in-budget result list.

---

## 3. Incremental Rollout Plan (Post-Hybrid-V2 Activation)

1. **Step 1 (Zero extra API cost):** Extract `comfort-upgrade` and `maximum-savings` hotel/flight variants from the **already-fetched** live Ignav offers and Nuitée `rateCache` replies on member searches (`FOUR_OPTION_SHARED_CACHE=shadow|on`, default off).
2. **Step 2:** Wire `maximum-adventure` role selection into `v2-optimizer.js` archive extraction using shared outbound hubs.
3. **Step 3:** Add frontend 4-tab layout (preserving existing 3-tab contract until flag enabled) and explicit opt-in consent control for optional modest budget upgrades.
4. **Gates:** 0 protected-budget violations, 100% verified `upgradeProof` on every Comfort Upgrade card, Ignav requests per member search `<= 9` (moving toward `<= 5–6` on guest/cached flows).
