# GV-DI-500-I1 — Offline Catalogue Integration Handoff

**Status:** READY FOR INDEPENDENT OFFLINE INTEGRATION REVIEW

## 1. Branch & Provenance

- **Branch:** `feature/gv-di-500-i1-offline-catalogue` (isolated worktree based on accepted V56.1-R3 `0fc5b0c3216ecd7a911ec588e5322c5156dc31ad`; PR #311 and Codex's separate frontend branch untouched)
- **Authoritative base:** `backend/data/unified-city-registry-1000-668b.json` (1,000 canonical identities, unchanged)
- **Frozen C2 source:** `GlobeVoy_GV-DI-500_Master_C2.zip` (`sourceMasterSha256`: `fa63014e5c60ea9d5376c06cedf8f819e62811ab0557f51a029f2af74d5add94`, `baselineCommit`: `903bdcfe8395cdf4516b796c2fa41559f2283d9a`)
- **Vendored runtime overlay:** `backend/data/gv-di-500-c2-overlay.json` (`916,489` bytes, SHA-256 `9093ac7c743cbe0f8769b73b8fe653536bf6f2109aa6f03c613f1190d13b3b27`, backend-only; zero provider keys, zero quarantined hotel counts, zero surface corridors, zero credentials, zero public frontend copies)

## 2. Implemented Files

- `backend/data/gv-di-500-c2-overlay.json` — compact, hash-pinned permitted runtime overlay (`gv-di-500-c2-runtime-overlay-v1`) carrying all 500 entries with explicit dormant activation (`bookable: false`, `origin_eligible: false`, `prototypeEnabled: false`), quarantine markers, calibrated 0–10 experience scores + evidence types, qualitative `experience_nominations` with model provenance, and 12-month seasonality classifications.
- `backend/services/domain/schedules/c2-catalogue-translator.js` — pure, deterministic translator (`validateC2Envelope`, `translateC2CatalogueOverlay`, `c2CatalogueOverlayMode`, `loadBundledC2Overlay`).
- `backend/services/domain/schedules/gateway-connectivity-interface.js` — additive, default-off (`CATALOGUE_OVERLAY_C2_V56=off`) integration refusing standalone C2 loading, enforcing exact `cityId` + `countryCode` matching (zero airport fallback), exposing qualitative interest classification in `matchInterests`, and returning `{ score: 0.5, known: false, state: 'unknown', advisoryOnly: true }` for unknown months in `seasonSuitability`.
- `tests/backend/gv-di-500-c2-offline-integration.test.cjs` — 11 targeted offline regression tests (registered in `scripts/run-tests.mjs`).

## 3. Translated Overlay Schema & Quarantine Evidence

- **Exact join & exclusion counts:**
  - `1,000` authoritative registry identities preserved with zero mutations to `cityId`, `code`, `airportCodes`, `city`, `country`, `countryCode`, `region`, `timeZone`, `lat`, `lng`, `destinationEligible`, `registryGroup`, `registrySubtype`, `requiresGatewayTransfer`, `minStayNights`, or `idealStayNights`.
  - `414` registered C2 entries translated for overlay enrichment (`415` registry-matched minus `1` registered identity hold `chengdu-cn`).
  - `85` proposed new identities excluded (`status: research_only`, cannot enter or activate).
  - `5` identity holds excluded (`chengdu-cn` plus 4 proposed holds).
  - `18` flight-market holds and `40` lodging quarantines (including the `3` C1R-D06 airport-indexed snapshots: `lecce-it`, `swakopmund-na`, `georgetown-gy`) tracked via `c2OverlayMeta.quarantine` with zero provider keys or hotel counts carried in the overlay.
- **Seasonality advisory policy (`C2_SEASONALITY_POLICY`):**
  - `recommended` -> `{ score: 1.0, known: true, state: 'recommended', advisoryOnly: true }`
  - `shoulder` -> `{ score: 0.65, known: true, state: 'shoulder', advisoryOnly: true }`
  - `low` -> `{ score: 0.25, known: true, state: 'low', advisoryOnly: true }`
  - `unknown` -> `{ score: 0.5, known: false, state: 'unknown', advisoryOnly: true }` (fixes partial-month `0.35` fallthrough on C2-enriched records; legacy path unchanged when disabled)
  - Coverage on the 414 translated entries: `2,719` known months and `2,249` unknown months.
- **Qualitative experience matching:**
  - Supported calibrated positive (`existing_globevoy_assessment >= 5.0`) -> relevance `1.0` (`supported-positive`, `sourceRefs: ['INT']`).
  - Editorial nominations (`relevant: true`) -> relevance `1.0` (`editorial-nomination`, `calibratedScore: null`, `sourceRefs` preserved; never converted to numeric scores).
  - Unknown (no assessment and no nomination) -> neutral `0.5` (`neutral: true`, never penalized as poor quality).
  - Supported calibrated low (`existing_globevoy_assessment < 5.0`, legacy `1–2`) -> `0.15` (`supported-low`, `sourceRefs: ['INT']`).
  - `83` of `91` registered destinations lacking numerical scores now participate in qualitative interest matching (`400/414` total enriched entries carry editorial nominations).

## 4. Representative Before/After Examples

| City | Case | Without C2 (Base Registry) | With C2 Overlay (`CATALOGUE_OVERLAY_C2_V56=on`) |
| --- | --- | --- | --- |
| `algiers-dz` (Algiers, `0` numerical scores, `fixedPanelMean: null`) | Interests `['history', 'culture']` | `score: 0`, `matched: []` | `score: 1`, `matched: ['history', 'culture']`, `editorialNominated` (`MODEL-Claude`, `MODEL-Codex`), `calibratedScore: null` |
| `algiers-dz` | Unnominated interest `['nature']` | `score: 0`, `matched: []` | `score: 0.5`, `neutral: true`, `unknown: ['nature']` |
| `aarhus-dk` (Aarhus, `6` numerical scores, `fixedPanelMean: 6.67`) | Positive `['culture']` / Unknown `['adventure']` / Low `['beaches']` | All `score: 0`, `matched: []` | `culture: 1.0` (`supported-positive`, calibrated `10`) > `adventure: 0.5` (`unknown`, `neutral: true`) > `beaches: 0.15` (`supported-low`, calibrated `0`) |
| `aarhus-dk` | Partial-month seasonality (`2027-06` vs `2027-10`) | Both `{ score: 0.5, known: false }` | `2027-06`: `{ score: 1, known: true, state: 'recommended', advisoryOnly: true }`; `2027-10`: `{ score: 0.5, known: false, state: 'unknown', advisoryOnly: true }` |

## 5. Verification Results

- `node --test tests/backend/gv-di-500-c2-offline-integration.test.cjs` + 8-file V56/V55/V54 suite: **128/128 PASS** (`0` fail, `12.5s`)
- `npm run test:repo`: **2/2 PASS** (`validate-repo.mjs` across 319 active files + `validate-organization.mjs`)
- Default-off runtime flags verified: `CATALOGUE_OVERLAY_C2_V56=off`, `GATEWAY_DISCOVERY_V56=off`, `SCHEDULE_PRESCREEN=off`, `EXPERIENCE_PORTFOLIO_V56=off`, `EXPERIENCE_PORTFOLIO_FLEX_V56=off`.

## 6. Remaining Limitations

- All 85 proposed new C2 destinations and 5 identity holds remain excluded from runtime enrichment until registry-owner adjudication and canonical registry onboarding.
- The 18 flight-market conflicts and 40 lodging quarantines (including `lecce-it`, `swakopmund-na`, `georgetown-gy`) remain quarantined pending owner sign-off.
- No live provider calls, schedule scoring activation, or frontend modifications were performed.
