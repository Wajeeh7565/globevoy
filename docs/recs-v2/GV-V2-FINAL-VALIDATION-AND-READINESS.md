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
| Ignav (follow-up round-trip fares) | 24 | 24 | 24 / 0 | US$0.048 | 14 new qualifying stay-length fare hits; requires single guarded 24-unit DynamoDB reconciliation (`receiptSha256: 6118019c6ce77408e43332ac65b48740d1391ad04994fa8832dd0fdb2efa06d1`) |
| Nuitée Places | 1 | 10 | 1 / 0 | US$0.010 | Resolved `gvdi-mg-nosy-be` (`ChIJEb_njzK4EyIRcKj9PGdCpgE`); remaining 9 localities disambiguated from retained Places observations (`9` calls / US$0.090 saved) |
| Nuitée Live Rates (`POST /v3.0/hotels/rates`) | 39 | 46 | 39 / 0 | Conditional live-rate risk | `2` parser smoke + `37` remaining flight-qualified markets; `7` under cap; zero Price Index, prebook, or retries |
| AeroDataBox | 0 | 0 | — | US$0.000 | Complete (`5,544` directional routes retained) |
| SerpApi | 0 | 0 | — | US$0.000 | Private Explore remains gated off for public serving |
| **Total Known Incremental** | **64** | **80** | **64 / 0** | **US$0.058** | Below US$0.148 max known incremental ceiling |

### Air-Compatible Additions Outcome (46 Total)
All 85 proposed additions remain dormant (`bookable: false`, `activationAllowed: false`) in `backend/data/gv-registry-expansion-02.json` pending separate registry promotion approval:

- **30 Fully Validated Air Candidates** (Ignav physical airport + live dated round-trip fare meeting `minimumRecommendedNights` + exact Nuitée locality + fee-accounted live property rate in USD):
  `gvdi-uz-samarkand`, `gvdi-uz-tashkent`, `gvdi-cn-xiamen`, `gvdi-jp-hakodate`, `gvdi-jp-naha`, `gvdi-id-labuan-bajo`, `gvdi-ph-panglao`, `gvdi-in-agra`, `gvdi-in-jodhpur`, `gvdi-in-udaipur`, `gvdi-in-varanasi`, `gvdi-bh-manama`, `gvdi-tr-gaziantep`, `gvdi-bg-plovdiv`, `gvdi-bg-sofia`, `gvdi-ro-cluj-napoca`, `gvdi-ro-sibiu`, `gvdi-fi-rovaniemi`, `gvdi-no-alesund`, `gvdi-gr-heraklion`, `gvdi-mg-nosy-be`, `gvdi-mu-port-louis`, `gvdi-zm-livingstone`, `gvdi-st-sao-tome`, `gvdi-nz-nelson`, `gvdi-vu-port-vila`, `gvdi-pf-papeete`, `gvdi-aw-oranjestad`, `gvdi-cw-willemstad`, `gvdi-gt-flores`.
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

- **Harness & Manifest:** `ops/global-expansion/v55-vs-v2-acceptance.cjs` (dry-run default, fail-closed `--execute --approval <file>` gate).
- **Pre-Registered Pairs:** 5 active matched pairs (10 searches, `200` max combined Ignav/Nuitée sends, US$0.40 max Ignav, `0` SerpApi sends, `PUBLIC_V2_SERVING=off`, `EXPERIENCE_PORTFOLIO_FLEX_V56=off`), including Pair 5 (`gvdi-bg-sofia`, `YYZ->SOF`) from our live-validated air cohort. Pair 6 (surface-transfer market) is explicitly deferred until contracted two-way live transfer quotes exist (`240`-send / 12-search ceiling preserved if Pair 6 is added later).
- **Ignav Ledger Headroom:** Production DynamoDB showed `104/670` daily and `3,126/4,750` monthly before our 24 follow-up Ignav calls; after reconciling the 24 follow-up calls, effective December usage is `3,150/4,750` (`1,600` monthly remaining; `542` daily remaining on 2026-12-10 UTC).
- **Lambda 4 KB Env Budget Remediation:** Live `globevoy-recommendations` env is `2,919` compact JSON bytes (`1,177` headroom). Omitting default-off switches (`EXPERIENCE_PORTFOLIO_FLEX_V56`, `SCHEDULE_PRESCREEN`, `SERPAPI_*`) and disabled SerpApi quota vars (and relying on `PUBLIC_V2_ADMISSION_TABLE` defaulting to `IGNAV_CONTROL_TABLE`) keeps the merged public V2 activation map at `~3,460` compact JSON bytes (`~636` bytes below AWS's 4,096-byte ceiling).
- **Production Rollback Artifacts Verified:**
  - Lambda rollback ZIP (`v55-1-r2-rc.zip`): SHA-256 Base64 `P9LwJTEKfRieieKYrqowGEsIIGiO97zybF+UUYbeoK4=` (matches live revision `cd74b203-f31c-4aa7-a3c6-80de18ac3294`).
  - Frontend rollback ZIP (`v55-1-r2-frontend.zip`): SHA-256 `bee480b517f4ecbce50fdb4d46f946661a6034ba197225247ed540294d379fa1` (matches `main` `903bdcf`).
