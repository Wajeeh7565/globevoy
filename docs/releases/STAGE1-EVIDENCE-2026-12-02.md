# Stage 1 deployment evidence: containment + GA4 (2026-12-02 UTC)

Approved by the repository owner in chat: merge PR #221 and deploy Stage 1, subject to CI passing, an unchanged production baseline, and the GA4 settings being confirmed. All three held.

## Code
| Step | Evidence |
|---|---|
| CI fix | `0782948`: `fetch-depth: 0` for the baseline job. The live-ancestry test is unchanged |
| PR #221 checks | 4/4 green on `0782948` (staging, isolated, production, Validate current Globevoy baseline) |
| Merge | `main` ff4b53f → **3b0a292** (merge commit, pushed). GitHub shows PR #221 merged |
| Clean-main tests | `npm test` 90/90, account 7, providers 6, release 6, web 5, browser 5 commands (31 tests): PASS |

## Packages (built from clean `main` 3b0a292)
| Package | Evidence |
|---|---|
| Backend `globevoy-hotel-containment.zip` | 4,475 files; SHA-256 hex `96e3fdf7…3de9`, base64 `luP99+zhEon39fr5p619Nk0VLupeQCzUVZYaP9vlPek=`. Production accounts YES, activity config NO (same as V35). Against V35: 1 file added (`verified-email.js`), 12 changed (containment + analytics), 0 removed. `production-account-build.json` identical. Ignav and Travelpayouts files unchanged |
| Website `production-hotel-containment.zip` | 508 files; SHA-256 `c14404d7…d846`; React and accounts on; live Maps key. `verify-live-ancestry`: **PASS**, 3b0a292 contains live 2c563c4 |

## Production changes (in runbook order)
1. **Baseline re-check:** account 216241083409; `$LATEST` CodeSha256 = V35 `6UlPyUcF…pv4=` → OK.
2. **IAM fence** `GVHotelComplianceContainment` (identical to the runbook JSON) on `globevoy-fare-map-collector`, `globevoy-recommendations-role-tdjd59uh` and `globevoy-verification-pilot-execution`. Simulation for the recommendations role:
   - `PI#city`, `MEM#hotel`: GetItem, Query and BatchWriteItem are **explicitDeny**;
   - `F#YTO#2027-02`, `META#job`: **allowed**;
   - S3 `opportunities/*` and `opportunities-firstrun/*`: **explicitDeny**.

   For the collector, `F#…` BatchWriteItem is allowed and `PI#city` is denied, so Travelpayouts collection is preserved.
3. **Pilots parked:** `globevoy-verification-738a98d` and `globevoy-verification-v28` reserved concurrency 1 → **0**. Nothing was deleted.
4. **Lambda code:** uploaded with a revision guard. `$LATEST` CodeSha256 = `luP99+zhEon39fr5p619Nk0VLupeQCzUVZYaP9vlPek=` (matches the package). State Active, update Successful.
5. **Lambda settings** (read, merge and revision guard; nothing written to disk):
   - removed `PRICE_INDEX_STORAGE`, `PRICE_INDEX_PLANNING`, `FARE_MAP_OPPORTUNITY_CATALOGUE`, `FARE_MAP_OPPORTUNITY_BUCKET`, `FARE_MAP_OPPORTUNITY_PREFIX`, `FARE_MAP_BEST_USE_TOPUP`;
   - added `FARE_MAP_SHOW_ESTIMATES=false`;
   - 45 → 40 keys. All other values unchanged, including `FARE_MAP_AVAILABILITY_FIRST=on`, `GV_ANALYTICS=on`, and the Ignav and Travelpayouts credentials. `GV_ANALYTICS_STORE_EMAIL` is **absent**.
6. **Published version 36**, "GV-HOTEL-COMPLIANCE-002 + GV-ANALYTICS (main-3b0a292), email storage off".
7. **Amplify** `dttux5e6ddtzb`/`main`: job **276 SUCCEED**.

## Verification (no supplier requests)
- `https://globevoy.com/release-manifest.json`: commit **3b0a292**, deployable, same file list as the package. 11/11 sampled served files match the package SHA-256.
- API CORS preflight: 204. CloudWatch since the deploy: 0 errors, 0 AccessDenied.
- Restricted data baseline (read-only counts, 02:33 UTC; nothing deleted):
  - `PI#city` 467 items;
  - `MEM#hotel` 1 item;
  - S3 `opportunities/` 0 versions;
  - `opportunities-firstrun/` 3,195 versions, newest 2026-11-30 16:19 UTC.

  Re-check after normal traffic: these counts and timestamps must not change.
- GA4 consent, live, in headless Chrome:
  - the banner shows;
  - **0** Google requests before Allow and **0** after Decline;
  - after Allow, gtag.js for G-9S8FY4GKGD loads;
  - the home page made no API calls.

### Problem found and fixed (not yet deployed)
After Allow, Google's tag sent **its own first `page_view` built from the raw address bar** (seen: `dl=https://globevoy.com/?utm_source=…&budget=4000&email=(redacted)`), despite `send_page_view:false`. Every other hit carried the cleaned URL. The cause is in Google's tag, not in our configuration; none of the configuration-order variants stopped it.

The fix is branch `gv-ga4-hit-scrub`, commit `59ad6e8`:
- `guardBeacons` cleans `dl` and `dr` on every GA4 hit (sendBeacon, fetch and image) before it leaves the browser;
- the duplicate manual page_view is removed, so pages are counted once.

It was tested against the live site by swapping in the new `ga4.js` in the browser only:
- home page: one page_view, `dl=https://globevoy.com/?utm_source=t`;
- results page with search parameters and a Google referrer: page_view and scroll both carry `dl=…/results.html?utm_campaign=dec2` and `dr=https://www.google.com/`;
- no leak; the API was blocked, so there were no supplier calls.

`npm test` 90/90; ga4-tag 7/7. Only `ga4.js` and its test change. No HTML page changes, because `ga4.js` is served with `max-age=0`.

**Until the fix is deployed,** only the first page_view of a visitor who clicked Allow carries the query string. Google already redacts email addresses in it. Stopgap you can apply now: GA4 Admin → Data streams → web stream → *Redact data* → turn on **URL query parameters** and list `budget, origin, originCode, currency, adults, children, rooms, sid, gid, parentSid, tripId, code, state, token`.

### Still to check (needs normal traffic or a real browser)
- **GA4 Realtime:** the headless checks are filtered by GA4 as bot traffic (Realtime and the 1-day report are both empty). Open globevoy.com in your own browser, click Allow, and look at GA4 → Reports → Realtime. Or run `node ops/analytics/ga4/ga4-report.mjs --days 1` after 24–48 hours.
- **Containment over traffic:** new Searches rows carry no hotel amounts; the `PI#city` and `MEM#hotel` counts and the `firstrun` newest version stay the same.

## Rollback (compliant)
Set `GV_HOTEL_RECOMMENDATIONS_PAUSED=on` (read, merge and revision guard). Keep the IAM fence and the contained site. **V35 and the old site zip are not used.**

## Stage 2: prepared, awaiting approval
1. Deploy the GA4 hotfix (`gv-ga4-hit-scrub` → PR → merge → website package → ancestry check → Amplify). This is website only; the backend is untouched.
2. Inline policy `GVAnalyticsVerifiedEmail` on `globevoy-recommendations-role-tdjd59uh`:
   `{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"cognito-idp:AdminGetUser","Resource":"arn:aws:cognito-idp:us-east-2:216241083409:userpool/us-east-2_gr7p2ySyA"}]}`
3. Add `GV_ANALYTICS_STORE_EMAIL=on` (read, merge and revision guard; no other change), then publish version 37. The runtime is nodejs24.x, which bundles the Cognito SDK.
4. Verify with your registered test account:
   - one signed-in search: the Users row gains `email`, `emailSource` and `emailUpdatedAt`, and `loginCount`/`searchCount` grow normally from their current values;
   - no `lookup-failed` in CloudWatch;
   - the Searches row contains no `@` and no hotel amounts.

   One search costs the usual paid verification requests; tell me if you prefer that I only watch for your next normal search.
5. Rollback: remove `GV_ANALYTICS_STORE_EMAIL`, then the policy. Stored emails remain (deleting them is a separate approval).
