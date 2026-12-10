# GlobeVoy V2 — Final Validation, Evidence Summary, and Production Readiness

Base integrated candidate: `84503b214944f7745c4fe2c9ffcdb5e071caec8a` (descendant of accepted baseline `457efbff15d03337d73b78c2a3f455acb4e9a27b`).
Canonical `main` remains at `903bdcfe8395cdf4516b796c2fa41559f2283d9a`. No merge, production deployment, or AWS infrastructure mutation was performed.

## 1. Completed AeroDataBox Schedule Dataset (Retained — Not Repeated)

- Retained v2 derived dataset: `GV-schedule-intelligence-live-v2.json` (`sourceSha256: 692e3a787fbf9153dee1f5d091b19ef7a7a94330b043b9bac813b8f4a0cc2401`).
- Coverage: `5,544` directional routes across `71` physical airports (`805` fresh airport-days, `59/60` route stats; `FMCV` unavailable on feed), January–May 2027, expires `2027-03-09T06:07:27.418Z`, `0` validation errors, `0` additional AeroDataBox calls in this cycle.
- Raw temporary airport-window files purged (`1,610` removed, `0` remaining).

## 2. Follow-Up Air-Destination Validation Campaign (December 10, 2026)

### Live Nuitée Parser Verification (2-Request Gate)
Before executing the full batch, the corrected Nuitée rate parser (`matchesMarket`, `matchesOccupancies`, explicit boolean `taxesAndFees[].included`, same-currency `USD` payable total) was verified on two live requests:
- `gvdi-uz-tashkent` (Tashkent, UZ, `2027-03-05..07`): HTTP 200, `8/8` exact identity rows, `16` qualifying offers, lowest fee-accounted stay `$153.44 USD` (`$142.54` + `$10.90` City Tax).
- `gvdi-bg-sofia` (Sofia, BG, `2027-03-05..07`): HTTP 200, `8/8` exact identity rows, `16` qualifying offers, lowest fee-accounted stay `$115.68 USD` (`$112.80` + `$2.88` City Tax).

### Full Follow-Up Batch Spend & Limits

| Provider | Dispatched | Approved Cap | HTTP 200 / Unsettled | Known Incremental Cost | Notes |
| --- | ---: | ---: | --- | ---: | --- |
| Ignav (follow-up round-trip fares) | 24 | 24 | 24 / 0 | US$0.048 | 14 new qualifying stay-length fare hits; 24-unit DynamoDB reconciliation already completed (do not reconcile again) |
| Nuitée Places | 1 | 10 | 1 / 0 | US$0.010 | Resolved `gvdi-mg-nosy-be` (`ChIJEb_njzK4EyIRcKj9PGdCpgE`); remaining 9 localities disambiguated from retained Places observations (`9` calls / US$0.090 saved) |
| Nuitée Live Rates (`POST /v3.0/hotels/rates`) | 39 | 46 | 39 / 0 | Conditional live-rate risk | `2` parser smoke + `37` remaining flight-qualified markets; `7` under cap; zero Price Index, prebook, or retries |
| AeroDataBox | 0 | 0 | — | US$0.000 | Complete (`5,544` directional routes retained) |
| SerpApi | 0 | 0 | — | US$0.000 | Private Explore remains gated off for public serving |
| **Total Known Incremental** | **64** | **80** | **64 / 0** | **US$0.058** | Below US$0.148 max known incremental ceiling |

### Air-Compatible Additions Outcome & Runtime Promotion (`21` Promoted)
All 85 proposed additions remain dormant (`bookable: false`, `activationAllowed: false`) in `backend/data/gv-registry-expansion-02.json`. Eligibility-checked runtime promotion is delivered via `backend/data/gv-registry-expansion-02-promoted.json` (`gv-registry-expansion-promoted-v1`), loaded by `backend/services/domain/schedules/registry-expansion.js` (`loadPromotedDestinations`) and consumed by `backend/services/domain/planner-v2/city-catalogue.js` when `REGISTRY_EXPANSION_PROMOTED_V56=on` (default `off`):

- **21 Clean, Conflict-Free, Non-Quarantined Promoted Air Destinations** (zero overlap with the 1,000 canonical registry IDs, display-name+country keys, or airports; tagged `expansionCandidate: true` so `nuitee-live-stays.js` and `generated-tour.js` enforce live arrival dates, `matchesMarket` locality, occupancy, and mandatory fee verification):
  `gvdi-uz-samarkand` (`SKD`), `gvdi-uz-tashkent` (`TAS`), `gvdi-cn-xiamen` (`XMN`), `gvdi-jp-hakodate` (`HKD`), `gvdi-id-labuan-bajo` (`LBJ`), `gvdi-ph-panglao` (`TAG`), `gvdi-in-agra` (`AGR`), `gvdi-in-jodhpur` (`JDH`), `gvdi-tr-gaziantep` (`GZT`), `gvdi-bg-plovdiv` (`PDV`), `gvdi-bg-sofia` (`SOF`), `gvdi-ro-sibiu` (`SBZ`), `gvdi-fi-rovaniemi` (`RVN`), `gvdi-gr-heraklion` (`HER`), `gvdi-mg-nosy-be` (`NOS`), `gvdi-zm-livingstone` (`LVI`), `gvdi-st-sao-tome` (`TMS`), `gvdi-nz-nelson` (`NSN`), `gvdi-vu-port-vila` (`VLI`), `gvdi-pf-papeete` (`PPT`), `gvdi-gt-flores` (`FRS`).
- **9 Validated Air Candidates Intentionally Excluded From Promotion (Safeguards Preserved):**
  - **2 Identity Holds Preserved (`c2Quarantine: true`):** `gvdi-in-udaipur` (`UDR`), `gvdi-in-varanasi` (`VNS`).
  - **7 Canonical Duplicate / Shared-Airport Conflicts Excluded:** `gvdi-jp-naha` (`okinawa-jp`/`OKA`), `gvdi-bh-manama` (`bahrain-bh`/`BAH`), `gvdi-ro-cluj-napoca` (`cluj-ro`/`CLJ`), `gvdi-no-alesund` (`aalesund-no`/`AES`), `gvdi-mu-port-louis` (`mauritius-mu`/`MRU`), `gvdi-aw-oranjestad` (`aruba-aw`/`AUA`), `gvdi-cw-willemstad` (`curacao-cw`/`CUR`).
- **55 Unsupported Additions Kept Dormant (`39` surface-dependent + `16` unvalidated air):**
- **7 Live Inventory with Supplier Locality-Label Alias** (returned live hotel inventory within market area, held by strict `matchesMarket` city-name equality):
  - `gvdi-kw-kuwait-city` (`Kuwait|KW`)
  - `gvdi-bg-varna` (`Varna City|BG`)
  - `gvdi-au-yulara` (`Ayers Rock|AU`)
  - `gvdi-ck-avarua` (`Rarotonga|CK`)
  - `gvdi-mt-valletta` (`St Julian's|MT`)
  - `gvdi-hn-roatan` (`West Bay|HN`, `Sandy Bay|HN`)
  - `gvdi-bm-hamilton` (`Hamilton Parish|BM`, `Southampton|BM`, `Tucker's Town|BM`, `Somerset|BM`, `Mount Pleasant|BM`)
- **2 Zero Seasonal Inventory on Sampled Dates:** `gvdi-in-leh` (March winter), `gvdi-gl-nuuk` (April).
- **7 No Qualifying Dated Ignav Stay Fare on Sampled Origins/Dates:** `gvdi-cl-puerto-natales` (`YYZ>PNT` 1-night fare below `minNights=2`; 7-day & `SCL>PNT` returned 0), `gvdi-cu-varadero`, `gvdi-br-bonito`, `gvdi-np-pokhara`, `gvdi-cr-la-fortuna`, `gvdi-bo-uyuni`, `gvdi-lk-galle`.

## 3. Surface-Dependent Destinations (39) and Quarantines

- **414 C2 Destination Intelligence Overlays & 1,000 Canonical Registry Records:** Preserved byte-for-byte intact (`sourceMasterSha256: fa63014e5c60ea9d5376c06cedf8f819e62811ab0557f51a029f2af74d5add94`).
- **39 Surface-Dependent Additions:** `37/39` surface gateways now appear in the `5,544`-route AeroDataBox v2 schedule dataset (`gvdi-pa-boquete: DAV` is outside the 71-airport set; `gvdi-az-sheki` still requires owner gateway approval for `GYD`). However, `0/39` have contracted live two-way ground-transfer API quotes (`priceVisitorBase` requires `source === 'supplier-live-quote'`), so all `39` remain safely dormant.
- **1 Existing Identity Hold (`chengdu-cn`):** Already active in the canonical 1,000-city registry (`CTU`/`TFU`); excluded from C2 overlay pending identity reconciliation.
- **14 Disputed Flight Markets:** All 14 C2-proposed distant international gateways (`PUS`, `HAN`, `CMB`, `AMM`, `MAN`, `OPO`, `FRA`, `GVA`, `TNG`, `ACC`, `BJX`, `YEG`, `GIG`, `SCL`) are confirmed in the `5,544`-route ADB dataset, but mutating canonical registry airports to distant gateways without contracted two-way surface transfers is prohibited; all 14 retain their flight-market quarantine.
- **40 Quarantined C2 Lodging Snapshots:** All 40 cities are active canonical registry destinations with canonical Agoda mappings; static C2 lodging snapshots stay quarantined while live Nuitée governs serving.

## 4. Matched V55 vs V2 Live Acceptance Campaign & Production Readiness

- **Harness, Metered Execution Path & Strict Evaluator:** `ops/global-expansion/v55-vs-v2-acceptance.cjs` implements:
  - `--dry-run` (default, zero network/AWS calls) to generate the SHA-256-pinned campaign plan (`planHash`).
  - `--execute --approval <file> [--ledger <file>] [--out <file>] [--schedule-stats <file>]` executing all 5 active matched pairs sequentially in alternating arm order through real `getGeneratedTour` serving, file-backed atomic `createExperimentBudget`, and fail-closed persistent DynamoDB Ignav + Nuitée quota enforcement (`assertPersistentQuotaConfig` + transactional `ignav-quota` / `nuitee-quota`).
  - Hardened `evaluateArmPayload`, `evaluatePairResult`, and `evaluateCampaignResult` rejecting empty (`tours: []`), missing, malformed, unexecuted, unverified, out-of-order, cap-exceeding, or misattributed responses.
- **Runner corrections (plan schema `gv-v55-vs-v2-acceptance-campaign-v2`; the earlier plan hash and any approval for it no longer apply):**
  1. The V2 arm runs the public serving lane: `publicServing.serveAdmitted`, the same function the Function URL route calls after admission, with a guest or member audience per pair (two guest pairs, three member pairs), no team access, booking evidence, the production request origin and the `v56` contract. Public C2, gateway ranking and the promoted destinations are active only on this lane. `PUBLIC_V2_SERVING` stays off in the deployed Lambda; admission counters are not used. The V55 arm stays the team control.
  2. The schedule aggregate is read through `SCHEDULE_STATS_PATH` (the runtime setting; the former `SCHEDULE_INTELLIGENCE_STATS_PATH` was never read). `--schedule-stats` is required, and the file must be the retained aggregate pinned in the plan (5,544 routes, sha256 `3eaa09a7…dae88`, the packaged `data/globevoy-derived-schedules-v2.json`) and must load with 5,544 routes before any send. Each V2 arm must report `destinationIntelligence` with `c2: true`, `gatewaySchedule: true`, `scheduleRoutes: 5544` and a ranking that consulted it, 21 promoted destinations, and signed booking evidence on every card. The campaign must show the schedule adjusting at least one ranking.
  3. The first failed arm or pair gate (or a runner error) stops the campaign. The run file is written after every arm, so the ledger, quota accounting and partial results survive; `stoppedEarly` names the pair, arm and issues.
- **Pre-Registered Pairs:** 5 active matched pairs (10 searches, `200` max combined Ignav/Nuitée sends, US$0.40 max Ignav, `0` SerpApi sends, `PUBLIC_V2_SERVING=off`, `EXPERIENCE_PORTFOLIO_FLEX_V56=off`), including Pair 5 (`gvdi-bg-sofia`, `YYZ->SOF`) exercising `REGISTRY_EXPANSION_PROMOTED_V56=on` on the V2 arm vs `off` on V55. Pair 6 (surface-transfer market) remains explicitly deferred until contracted two-way live transfer quotes exist (`240`-send / 12-search ceiling preserved if Pair 6 is added later).
- **Executable Verification & Acceptance Commands (for Codex / Operator):**
  - Offline end-to-end regression proof (mocked Ignav, Nuitée, and transactional DynamoDB quotas — 0 paid calls):
    - `node --test tests/backend/promoted-destinations-v2.test.cjs tests/backend/v55-vs-v2-acceptance.test.cjs`
  - Dry-run plan generation (0 paid calls):
    - `node ops/global-expansion/v55-vs-v2-acceptance.cjs --dry-run --out <plan.json>`
  - Owner-approved live campaign execution (requires signed approval matching `planHash` + live AWS DynamoDB quota env for both Ignav and Nuitée):
    - `node ops/global-expansion/v55-vs-v2-acceptance.cjs --execute --approval <signed-approval.json> --ledger <campaign-ledger.json> --out <campaign-results.json> --schedule-stats <globevoy-derived-schedules-v2.json>`
    - The public lane also needs `BOOKING_EVIDENCE_SIGNING_KEY` or `IGNAV_API_KEY` in the runner environment, as in production.
- **Ignav Ledger Headroom:** Production DynamoDB already reflects the reconciled 24 follow-up Ignav calls (`3,150/4,750` monthly; `1,600` monthly remaining; do not reconcile again).
- **Lambda 4 KB Env Budget Remediation:** Live `globevoy-recommendations` env is `2,919` compact JSON bytes (`1,177` headroom). Omitting default-off switches (`EXPERIENCE_PORTFOLIO_FLEX_V56`, `SCHEDULE_PRESCREEN`, `SERPAPI_*`) and disabled SerpApi quota vars (and relying on `PUBLIC_V2_ADMISSION_TABLE` defaulting to `IGNAV_CONTROL_TABLE`) keeps the merged public V2 activation map at `~3,500` compact JSON bytes (`~596` bytes below AWS's 4,096-byte ceiling even with `REGISTRY_EXPANSION_PROMOTED_V56=on`).
- **Production Rollback Artifacts Verified:**
  - Lambda rollback ZIP (`v55-1-r2-rc.zip`): SHA-256 Base64 `P9LwJTEKfRieieKYrqowGEsIIGiO97zybF+UUYbeoK4=` (matches live revision `cd74b203-f31c-4aa7-a3c6-80de18ac3294`).
  - Frontend rollback ZIP (`v55-1-r2-frontend.zip`): SHA-256 `bee480b517f4ecbce50fdb4d46f946661a6034ba197225247ed540294d379fa1` (matches `main` `903bdcf`).
