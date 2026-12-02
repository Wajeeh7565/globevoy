# Reversal of GV-HOTEL-COMPLIANCE-002 (Nuitée containment): review and approval

**Status: prepared, not deployed. Needs Mehdi's approval of the supplier risk before any production step.**

Requested by the repository owner on 2026-12-02: restore GlobeVoy to how it worked before the compliance update, keeping analytics, authentication, the encoding fix and other unrelated work. The only UI change is lifting the trip total and Book bar above the browser's link preview.

## What is restored

| Area | Before reversal (containment, live now) | After reversal |
|---|---|---|
| Recommendation page | "View itinerary" plus an inline "Booking options" panel | One **"View trip & book"** button |
| Navigation | The quote stays in the results page only | Recommendation → itinerary → booking, carrying the verified quote |
| Prices on itinerary and booking | "Current price unavailable" | The same live price on all three pages |
| Hotel pricing | The planner uses regional tables only | Pre-containment hotel pricing: Price Index, live-rate memory, opportunity catalogue, Best Use top-up |

## Baseline and method

- **Pre-containment baseline:** `ff4b53f` (GV-AVAILABILITY-002 release record, Lambda version 35).
- **Containment commits reverted:** `08adf20` "Contain Nuitée pricing storage and catalogue use" and `9f8d476` "Keep verified booking available without quote persistence". They are reverted with `git revert`, so history is kept.
- **Kept:** every other commit since the baseline:
  - GA4 consent tag and hit scrub (`ce50f1c`, `59ad6e8`);
  - verified-email analytics (`458beb4`) and the DynamoDB analytics tables;
  - `auth.globevoy.com` sign-in (`534df32`);
  - the CI fix (`0782948`) and the release documents.
- **Encoding fix:** the corrupted characters were introduced by `08adf20` itself, so the restored `results.html` and `results.js` are the clean baseline copies.
- **Check:** compared with `ff4b53f`, every changed file is accounted for by a kept commit. The only content differences are the GA4 loader lines, verified-email analytics, the custom auth domain, the release tooling, and the two changes below.

## Additional changes on this branch

1. `frontend/pages/multi-city-trip.html` and `frontend/styles/site.css`: on screens wider than 600px, the trip total and Book bar sit in the page just above the footer (GlobeVoy logo, About, Privacy, Terms), as Mehdi asked. Chrome's link preview appears in the bottom-left of the window, over the footer, so it cannot cover the total. At 600px and below the original fixed bottom bar is kept. Colours, type and footer links are unchanged. The page-layout hash entry is recorded as owner-approved.
2. `tests/frontend/classic-save-browser.test.cjs`: the restored itinerary journey test predates the GA4 consent banner, which covered the Book button at 390px. The test now starts as a visitor who has already declined analytics. No assertion changed.

The red crosses in Mehdi's screenshot are annotations. No button is removed, and the destination preview close button stays.

## Compliance protections this reverses (for Mehdi)

| # | Protection removed | Supplier risk |
|---|---|---|
| 1 | **Quotes in the browser.** The verified quote, including Nuitée hotel rates, is again stored in browser storage and passed to the itinerary and booking pages (`trip-handoff.js`, `trip-search.js`, `api-client.js`). The `quotePolicy: transient-v1` client marker goes | Nuitée rates persist on the customer's device beyond the page that fetched them |
| 2 | **Saved trips.** They can again carry the verified quote and hotel offer (`staging-saved-trips-705c.js`) | Nuitée rates stored server-side with a saved trip |
| 3 | **Hotel Price Index.** Collector, store and import are reopened (`hotel-price-index/*`, `nuitee-price-index*.mjs`) | Nuitée rates stored and aggregated in DynamoDB `PI#city` |
| 4 | **Live-rate memory.** Restored (`hotel-price-memory.js`) | Nuitée rates reused across searches (`MEM#hotel`) |
| 5 | **Opportunity catalogue.** Generation and ranking restored (`ops/opportunities/*`, `generated-tour.js`) | Catalogues derived from Nuitée prices in S3 `opportunities/` |
| 6 | **Repeat hotel passes.** Second-pass cheapest and upgrade checks return | More Nuitée rate requests per search |
| 7 | **Analytics hotel amounts.** Hotel prices are written to analytics rows again (`analytics-v1.js`, `verification-analytics.js`, `search-activity.js`) | Nuitée amounts in the analytics DynamoDB tables |
| 8 | **Live diagnostics and pilots.** Quote diagnostics, the fee diagnostic and the pilot scripts can run again (`ops/providers/*`, `replay-snapshot.mjs`) | Recorded quote amounts |
| 9 | **Server-side check.** `GV_REQUIRE_TRANSIENT_QUOTE_CLIENT` is removed from `backend/config/lambda-settings.json` | Older clients that store quotes are accepted |

## What production deployment would also involve (separate approval each; nothing done)

The site and the Lambda must change **together**. Production Lambda `$LATEST` still runs the containment code (CodeSha256 `luP99+zh…Pek=`) and requires the transient-quote marker, which the reverted site no longer sends. A reverted site on the current backend would therefore fail its booking and quote calls.

1. **Backend:** package this branch (after merge) with `ops/release/package-backend.cjs`. Upload it, then publish a new version (V38). Rollback is V37.
2. **Lambda settings:** containment removed `PRICE_INDEX_STORAGE`, `PRICE_INDEX_PLANNING`, `FARE_MAP_OPPORTUNITY_CATALOGUE`, `FARE_MAP_OPPORTUNITY_BUCKET`, `FARE_MAP_OPPORTUNITY_PREFIX` and `FARE_MAP_BEST_USE_TOPUP`, and added `FARE_MAP_SHOW_ESTIMATES=false`.
   - Full pre-containment hotel pricing needs the removed keys restored to their V35 values.
   - Without them, the code is restored but those features stay off.
3. **IAM:**
   - The inline deny policy `GVHotelComplianceContainment` is still on `globevoy-fare-map-collector`, `globevoy-recommendations-role-tdjd59uh` and `globevoy-verification-pilot-execution`.
   - While it stays, the reopened Price Index, memory and catalogue paths are denied at AWS level.
   - Removing it is an IAM change and needs explicit approval.
4. **Pilots:** `globevoy-verification-738a98d` and `globevoy-verification-v28` stay at reserved concurrency 0 unless separately approved.
5. **Website:** build from clean `main`, run `verify-live-ancestry`, upload to Amplify `dttux5e6ddtzb`/`main`.

## Tests on this branch (no supplier calls)

| Group | Result |
|---|---|
| `npm test` | 89/89 commands |
| `account` | 7/7 |
| `providers` | 6/6 |
| `release` | 7/7 |
| `web` | 5/5 |
| `browser` (mocked APIs) | 5/5 commands |

The `browser` group covers:
- home → results → itinerary → booking at 1440px and 390px;
- the same live price on results, itinerary and booking;
- the classic Save to My Trips flow.

The containment-only test `tests/backend/hotel-containment.test.cjs` is removed by the revert, which accounts for 89 rather than 90 commands.

Not tested: a live production search, because it needs the backend deployed and calls paid suppliers.
