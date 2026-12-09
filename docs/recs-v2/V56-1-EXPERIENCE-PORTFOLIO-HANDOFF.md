# GV-V56.1 — Experience Portfolio Integration Review Handoff

**Branch:** `feature/gv-v56-experience-portfolio-interfaces`  
**Base (`main`):** `903bdcfe8395cdf4516b796c2fa41559f2283d9a` (untouched; production Lambda v56 & Amplify Job 285 unchanged)  
**Activation State:** All V56 flags strictly **disabled by default** (`EXPERIENCE_PORTFOLIO_V56=off`, `EXPERIENCE_PORTFOLIO_FLEX_V56=off`, `GATEWAY_DISCOVERY_V56=off`, `SCHEDULE_PRESCREEN=off`). Zero merges, zero deployments, zero paid requests.

---

## 1. Scope Implemented

### A. Shared-Pool Four-Option Integration ([generated-tour.js](../../backend/services/domain/tours/generated-tour.js), [experience-portfolio-contract.js](../../backend/services/domain/portfolio/experience-portfolio-contract.js))
- **Team-scoped, default-off gate:** Executes only when `EXPERIENCE_PORTFOLIO_V56` is `shadow` or `on` on `poolMode` (`want > 1`) for authorized team sessions (`options.plannerV2Team`) or explicit offline tests. Public V1 traffic and V55 team baseline (`off`) remain 100% unchanged.
- **One shared candidate & verification pool:** Reuses the existing verification session, 20 combined send cap (`FARE_MAP_VERIFICATION_BUDGET=20`), and 8-check limit. Never launches four independent searches.
- **Zero-extra-send Comfort Upgrade synthesis:** Anchors on the contract's `balanced-experience` live tour and synthesizes a distinct Comfort Upgrade offer exclusively from existing current-session `rateCache` replies using a strict cache-only `fetch` blocker and read-only `verification` wrapper (`reserve: () => false`). Guarantees **0 extra Ignav sends and 0 extra Nuitée sends**.
- **Original offer preservation & non-bookable snapshot guard:**
  - When `EXPERIENCE_PORTFOLIO_V56=on`, in-place hotel mutation (`topUpBestUse` / `upgradeForRole`) is skipped so the original `Balanced Experience` tour remains intact as an independently live-verified bookable offer alongside `Comfort Upgrade` (which carries V55.1 `originalVerifiedBaseline`, `upgradeEvidence`, and machine-verified `proof`).
  - `isLiveVerifiedTour` rejects `isBaselineSnapshot: true`, `snapshotOnly: true`, and any object lacking live flight and live hotel verification records (`liveFareVerified` / `providerDateEvidence.sourceType==='LIVE'` and `livePriceVerified` / `nuiteeLiveRate`). A bare baseline snapshot can never be presented as an independently bookable offer.
- **Honest option count & proof gates:** Returns up to 4 distinct verified options (`balanced-experience`, `maximum-savings`, `comfort-upgrade`, `maximum-adventure`). Never forces 4 cards when fewer genuinely distinct live-verified options qualify; rejects price-only Comfort Upgrades (`ratingDelta < 0.5` with no refundable/breakfast/flight-stop/duration improvement).
- **Explicit customer consent for above-budget options:** Strictly fail-closed (`parseBudgetFlexConsent` returns `allowed: false, maxExtraDisplay: 0` unless `EXPERIENCE_PORTFOLIO_FLEX_V56=on`, `query.budgetFlexOptIn=true`, and `budgetFlexAmount > 0`, bounded by currency cap and `15%` of entered budget). When opted in, verified near-budget candidates (`protectedBudget < liveTotal <= protectedBudget + maxExtraDisplay`) are collected into `flexVerifiedPool` without ever displacing in-budget trips and are returned with `requiresBudgetFlexConsent: true` and `flexDisclosure`.

### B. Unified 1,000-City Registry & 500-City Catalogue Compatibility ([gateway-connectivity-interface.js](../../backend/services/domain/schedules/gateway-connectivity-interface.js))
- `createDestinationCatalogueAdapter` consumes `backend/data/unified-city-registry-1000-668b.json` (`records[]`, **1,000 cities**), optional non-restrictive metadata enrichment (`enrichmentSource`, e.g. `destination-meta.js`), and the upcoming research-curated **500-city catalogue** schema (`gv-destination-intelligence-catalogue-v1`, `cities[]`) without inventing 500-city contents or hardcoding any city pairs/triples.
- `byAirport` indexing prioritizes primary direct airport hubs (`!requiresGatewayTransfer`) over gateway-transfer satellite cities (e.g., `YYC` resolves cleanly to `Calgary (CA)` rather than `Banff`).

---

## 2. Preserved AeroDataBox Stage 1 Dataset Verification

- **Artifact preserved untouched:** `.cache/schedules/stage1-route-stats.json` (`886,013` bytes, `0` raw captures retained).
- **Schema & numeric version confirmation:**
  - Top-level keys: `schema`, `derivedAt`, `expiresAt`, `coverage`, `routes`.
  - `schema`: `"gv-schedule-route-stats-v1"`.
  - **Numeric `schemaVersion`:** **not present (`null` / omitted)** in the frozen V55 `deriveRouteStats` output ([schedule-intelligence.js](../../backend/services/domain/schedules/schedule-intelligence.js#L183)). Period-specific validity (`monthStats` per covered month, zero raw fields, finite future `expiresAt`) is enforced by `validateDerivedDataset(dataset, { requirePeriodStats: true })`, which passes with **`ok: true`, `routes: 321`, `coverageAirports: 2`, `errorCount: 0`**.
- **Month-specific coverage:** `YYZ` and `LIS`, 35 covered days each across 5 complete 7-day weeks: `2027-01`, `2027-02`, `2027-03`, `2027-04`, `2027-05`. Unobserved months (`2026-12`, `2027-06`, etc.) return strictly `unknown`.
- **Refresh requirement:** `derivedAt: 2026-12-09T06:07:27.418Z`, **`expiresAt: 2027-03-09T06:07:27.418Z`** (90-day TTL). Because `expiresAt` occurs **before** the `2027-04` and `2027-05` travel weeks, the dataset must be refreshed before `2027-03-09` if spring 2027 schedules are used past that date.
- **Unified 1,000-city registry join check (`YYZ` & `LIS`, `2027-05`):** `catalogueSize: 1000`; resolved all top Group 1 (`LIS:Lisbon(PT)`, `CUN:Cancun(MX)`, `YYT:St. John's(CA)`, `YVR:Vancouver(CA)`, `YYC:Calgary(CA)`, `YEG:Edmonton(CA)`, `YQM:Moncton(CA)`, `YHZ:Halifax(CA)`) and Group 2 (`OPO:Porto(PT)`, `AMS:Amsterdam(NL)`, `BCN:Barcelona(ES)`, `DUB:Dublin(IE)`, `LYS:Lyon(FR)`, `MAD:Madrid(ES)`, `MRS:Marseille(FR)`, `SVQ:Seville(ES)`) airports dynamically with zero hardcoded routes.

---

## 3. Targeted Offline Evaluation: Existing 3-Option vs V56.1 4-Option Portfolio

Executed through `getGeneratedTour` (`tests/backend/v54-shuffle-harness.cjs`, zero paid requests, identical candidate pools & mocked live providers, 20-send cap):

| Scenario | Existing 3-Option (`EXPERIENCE_PORTFOLIO_V56=off`) | V56.1 4-Option (`EXPERIENCE_PORTFOLIO_V56=on`) | Ignav + Nuitée Sends (3-Opt vs 4-Opt) | Flex Cards / Budget Violations |
| --- | --- | --- | --- | --- |
| **C\$3,000 standard multi-tier (in-budget)** | 3 cards (`C$1,630 / C$720 / C$1,450`) | **4 cards:** Balanced `C$1,450`, Savings `C$720`, Comfort `C$1,710` (`+1.2★`, RFN, breakfast), Adventure `C$1,630` (`+3n`) | `8+5 = 13` vs `8+5 = 13` (`0` extra, `2` cache reuses) | `0` flex / `0` violations |
| **C\$2,600 near-budget Adventure (no opt-in)** | 2 cards (`C$1,450 / C$720`) | **3 in-budget cards:** Balanced `C$1,450`, Savings `C$720`, Comfort `C$1,710` (Adventure held back) | `8+7 = 15` vs `8+7 = 15` (`0` extra, `2` cache reuses) | `0` flex / `0` violations |
| **C\$2,600 near-budget Adventure (`+C$200` opt-in)** | 2 cards (`C$1,450 / C$720`) | **4 cards:** Balanced `C$1,450`, Savings `C$720`, Comfort `C$1,710`, Adventure `C$2,440` (`+C$100` over protected, disclosed) | `8+7 = 15` vs `8+7 = 15` (`0` extra, `2` cache reuses) | `1` disclosed flex / `0` unconsented |
| **C\$2,500 limited inventory (2 trips, no comfort gain)** | 2 cards (`C$1,450 / C$720`) | **2 cards:** Balanced `C$1,450`, Savings `C$720` (honestly omits Comfort & Adventure) | `5+3 = 8` vs `5+3 = 8` (`0` extra) | `0` flex / `0` violations |

---

## 4. Verification & Focused Review Checklist

- **Targeted tests (`33/33` passed, `0` failures):**
  - `node --test tests/backend/v56-experience-portfolio-interfaces.test.cjs tests/backend/v55-1-quality-fixes.test.cjs tests/backend/v54-shuffle-parity.test.cjs tests/backend/schedule-intelligence.test.cjs tests/backend/schedule-seasonality.test.cjs`
- **Review focus areas for Codex:**
  1. Cache-only Comfort Upgrade isolation in `generated-tour.js` (`cacheOnlyFetch` + `cacheOnlyVerify`) — confirm zero accidental network sends when `rateCache` lacks a key.
  2. Non-bookable baseline snapshot rejection (`isLiveVerifiedTour`) and preservation of the untouched live Balanced offer alongside Comfort Upgrade.
  3. Explicit-consent budget flex separation (`flexVerifiedPool` never displaces in-budget `shown` candidates; `zeroUnconsentedBudgetOverruns`).
  4. Shadow-mode and default-off behavioral equivalence against V55 team baseline and public V1 traffic.
  5. Unified 1,000-city registry `byAirport` primary-hub resolution (`!requiresGatewayTransfer`) and 500-city catalogue contract neutrality.

---

## 5. Remaining Boundaries & Next Gate
- **Frontend UI (`V56.2`)** for 4-card tabs and explicit `+C$100–C$200` consent toggle is intentionally deferred until backend V56.1 review passes.
- **Flight-side Comfort Upgrade reuse** (storing the fastest/nonstop Ignav offer alongside cheapest in `ignav-fare-cache.js` for zero-extra-send flight upgrades) is ready as an additive follow-up once V56.1 is reviewed.
- **No merges, deployments, paid tests, or flag activations** will occur without independent review and explicit owner approval.
