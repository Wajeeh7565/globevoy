# GV-REC-V2-V49: Agoda accommodation lookup by stable city identity

**Status:** code and tests. Nothing deployed.
- The fix is on by default once deployed.
- `FARE_MAP_AGODA_CITY_KEYS=off` restores the old lookup.

## Problem
`cityAccommodation(row)` in `fare-map-optimizer.js` reads the Agoda city summary (`backend/data/agoda-city-accommodation-summary.json`) by market code only. The summary is keyed by catalogue city code. Six eligible markets use an airport code as their market code, while the summary files the same city under its IATA metropolitan code:

| City (`cityId`) | Market code | Summary key |
|---|---|---|
| `montreal-ca` | YUL | YMQ |
| `beijing-cn` | PEK | BJS |
| `shanghai-cn` | PVG | SHA |
| `washington-d-c-us` | DCA | WAS |
| `reykjavik-is` | KEF | REK |
| `dakar-sn` | DSS | DKR |

As a result, these cities had:
- no hotel supply;
- the default hotel quality of 0.35;
- a stay-tier cap of 0.

Every consumer of the summary was affected:
- the fare-map optimizer's thin-city and dynamic-city checks;
- the V2 planner's city attractiveness (`planner-v2/city-catalogue.js`);
- the opportunity world, which excluded these cities for lack of hotel evidence (`opportunities/opportunity-world.js`).

## Change
**`backend/services/domain/fare-map/agoda-summary-keys.js`** holds an explicit mapping keyed by the registry's stable `cityId`, never inferred from codes.
- **Validation, enforced by the tests:**
  - each city is an eligible market;
  - its own market code has no summary entry, so no existing data is hidden;
  - each summary key exists, and there is one key per city.
- **No borrowing.** A summary key owned by the mapping is never read for another city. Saint-Louis (Senegal), an ineligible registry row, is filed under DKR, and DKR in the summary is Dakar. Saint-Louis therefore no longer borrows Dakar's hotels.
- **The optimizer** resolves the key through this module. The summary file is unchanged.

## Offline before and after
Rebuilt offline from the repository; there is no provider request.

| City | Good 3–4★ | Hotel quality | Stay-tier cap | V2 attractiveness (rank of 443) | Opportunity world |
|---|---|---|---|---|---|
| Montreal (YUL) | none → 93 | 0.35 → 0.94 | 0 → 1 | 0.805 (387) → 0.982 (65) | excluded → regional estimate |
| Beijing (PEK) | none → 128 | 0.35 → 0.916 | 0 → 1 | 0.805 (383) → 0.975 (109) | excluded → regional estimate |
| Shanghai (PVG) | none → 316 | 0.35 → 0.94 | 0 → 1.5 | 0.805 (389) → 0.982 (72) | excluded → regional estimate |
| Washington (DCA) | none → 155 | 0.35 → 0.94 | 0 → 1.5 | 0.787 (406) → 0.964 (161) | excluded → regional estimate |
| Reykjavik (KEF) | none → 73 | 0.35 → 0.976 | 0 → 1 | 0.805 (388) → 0.993 (17) | excluded → regional estimate |
| Dakar (DSS) | none → 1 | 0.35 → 0.274 | 0 → 0 | 0.774 (415) → 0.751 (423) | excluded (unchanged; 1 good hotel is below the 5 required) |

- **Opportunity world:** 375 → 380 cities; exclusions for no hotel evidence fall from 68 to 63.
- **All other cities are unchanged.** A test checks every other registry and dynamic row (more than 3,000) against a direct lookup.

**Toronto fare-map searches do not change yet.** The V48 Toronto replay fixture (4 December) holds Travelpayouts rows for these cities only under the metropolitan codes:
- root: YMQ 3, WAS 3, BJS 4, SHA 3, REK 2;
- partitions: 8 to 32 each.

The optimizer keys fare candidates by market code (`fare-map-optimizer.js`, candidate map and fare filter), so it drops those rows. The cities therefore never enter a Toronto fare-map trip today. That is a separate identity gap on the fare side (see "Not in this change").

## Not in this change
1. **Fare-side metropolitan codes.** Toronto fares filed under YMQ, WAS, BJS, SHA and REK are dropped. Resolving them needs its own change: off by default, with an offline replay before and after.
2. **Eleven more eligible markets have no summary entry at all:** HBE, BGY, DAR, DJE, HGH, RMF, KNO, XIY, SCO, VTE, CAN. No validated alternative key exists, so they need a rebuild of the summary from the Agoda feed. They are not mapped by guesswork.
3. **Registry preferred airports for two of these cities are closed:** Beijing → NAY and Dakar → DKR. This is reported in the V49 report. The calendar plan overrides them.

## Checks
- `tests/backend/fare-map-agoda-keys.test.cjs` has 5 tests, registered. They cover:
  - the mapping's validation;
  - the affected cities;
  - every unaffected city;
  - the Saint-Louis collision;
  - rollback.
- `npm run test:repo` and the backend group (79 commands) pass.
- **One existing assertion changed (for review).** `planner-v2-hands-on-fixes.test.cjs` compared the cheapest trip in the calibrated and uncalibrated runs' top 12.
  - Those are different trip sets ranked by utility, so their minimums are not ordered.
  - With Montreal's real hotel supply, the uncalibrated top 12 replaces a single-city New York trip (US$935) with Montreal combinations (from US$1,282). The calibrated run is unchanged (from US$1,095). No trip got cheaper.
  - The test's stated intent is now checked exactly on every leg: calibrated legs at planning price × 1.89, uncalibrated legs at planning price.
  - It passes both with the fix and with `FARE_MAP_AGODA_CITY_KEYS=off`.

## Deployment and rollback
- **Deploy:** the standard revision-guarded deploy. No setting is needed.
- **Rollback:** set `FARE_MAP_AGODA_CITY_KEYS=off`, or publish the previous version.
