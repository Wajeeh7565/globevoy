# GV-REC-V2-V50: accommodation evidence (Task E)

**Status:** one small code change (two more Agoda summary keys) with tests, plus readiness checks. Nothing deployed and no experiment run.

## 1. The 11 eligible markets without an Agoda summary
The summary (`backend/data/agoda-city-accommodation-summary.json`, built 27 November from the partner feed export) is keyed by catalogue city code. Each market was checked against the summary keys, its registry airports, the provider city code and the provider mapping's Agoda city.

| Market | City | Finding | Action |
|---|---|---|---|
| HBE | Alexandria | Filed under the city code ALY (214 properties, 7 good 3–4 star) | **Mapped** |
| KNO | Medan | Filed under the city code MES (1,016 properties, 91 good 3–4 star) | **Mapped** |
| XIY | Xi'an | Filed under SIA: 547 hotels, but no ratings and 29 reviews in all | Not mapped (owner decision): it would rank Xi'an below the no-data default (quality 0.15 against 0.35) |
| BGY | Bergamo | Only inside Milan's MIL entry (25 km radius of Milan) | Not mapped: Bergamo is a separate destination |
| DAR | Dar es Salaam | The feed has the city (Agoda city 18094, 176 hotels); no summary row | Needs a summary rebuild from the feed |
| DJE | Djerba | The feed has the city (17042, 102 hotels); no summary row | Same |
| HGH | Hangzhou | The feed has the city (14892, 6,909 hotels); no summary row | Same |
| RMF | Marsa Alam | The feed has the city (78545, 11 hotels); no summary row | Same |
| SCO | Aktau | The feed has the city (78918, 22 hotels); no summary row | Same |
| VTE | Vientiane | The feed has the city (10871, 418 hotels); no summary row | Same |
| CAN | Guangzhou | The feed has the city (10112, 8,581 hotels); no summary row | Same |

**Why seven are missing:**
- The provider mapping verifies each of the seven against the uploaded feed, with an exact Agoda city and a hotel count.
- The summary has no row for them, so they were left out when the summary was built. A missing Agoda feed entry is not the cause.
- The summary's quality fields need the original feed export, which is not stored in the repository or locally. Nothing was estimated or filled in.

**Proposed fix:** rebuild the summary for these seven from the same feed export. This needs the owner to supply the export again.

## 2. Change in this branch
`backend/services/domain/fare-map/agoda-summary-keys.js` maps two more cities:
- `alexandria-eg` → ALY;
- `medan-id` → MES.

These are the same provider city codes as the fare-identity map (PR #280).
- Alexandria: stay-tier cap 0 (7 good 3–4 star properties is below every supply threshold) and hotel quality 0.56.
- Medan: stay-tier cap 1 and hotel quality 0.92.

**Tests:** `tests/backend/fare-map-agoda-keys.test.cjs` covers the eight mappings, the unaffected cities, the colliding code and rollback (`FARE_MAP_AGODA_CITY_KEYS=off`).

## 3. The V49 six-city fix in the deployed release
- **Version 49** (`main` `f651da3`) contains `agoda-summary-keys.js`, and `FARE_MAP_AGODA_CITY_KEYS` is unset in production, so the fix is on.
- **Check against the deployed tree:**

| City | Hotels found | Stay-tier cap | Hotel quality |
|---|---:|---:|---:|
| Montreal | 250 | 1 | 0.94 |
| Beijing | 6,689 | 1 | 0.92 |
| Shanghai | 8,163 | 1.5 | 0.94 |
| Washington | 437 | 1.5 | 0.94 |
| Reykjavik | 113 | 1 | 0.98 |
| Dakar | 66 | 0 | 0.27 |

  Before the fix each city had no supply and a cap of 0.
- **Live check:** the V49 smoke search (Toronto, C$2,500) did not reach these cities, so a live check of them is still open.

## 4. Nuitée 8-second deadline experiment: ready, not run
- The design, the decision rule and the tool (`ops/nuitee/rate-deadline-experiment.cjs`) are in the deployed tree.
- The design is in `GV-REC-V2-V49-NUITEE-COVERAGE-AND-RELIABILITY.md` section 4a: 16 searches in ABBA blocks, and acceptance only if hotel coverage holds.
- **Metrics:**
  - timeouts;
  - Nuitée and search latency;
  - hotels and offers per stay;
  - empty results (stays with zero hotels);
  - priced stays;
  - verified itinerary success;
  - sends.
- **V49 logs the new counts:** the smoke search's `gv-verification-invocation` event recorded three priced stays (19, 20 and 13 hotels; 18, 20 and 12 usable offers). It also recorded 3 Nuitée sends, no timeouts and `providerTimeoutS: null`, which is the control arm.
- **To run:** owner approval, then the ABBA blocks with revision-guarded configuration switches. The setting is unset after the run either way.

## 5. Price Index expiry and retention
- **Expiry:** Price Index rows carry a DynamoDB TTL. The rows collected on 28 November expire on 2 January 2027 (35 days).
- **Usage:** unchanged. This branch does not read or widen the Price Index.
- **Owner decision:** whether 35 days matches the permitted retention needs the owner to confirm against the supplier terms. This change does not alter the TTL.
