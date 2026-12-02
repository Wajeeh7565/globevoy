# Combined release: GV-HOTEL-COMPLIANCE-002 (containment) + GV-ANALYTICS

Branch `gv-release-containment-analytics` = `codex/gv-hotel-containment` (9f8d476) with `gv-analytics-dec2` (c1276a0) merged in. Both branches start from `main` ff4b53f. **Nothing has been deployed.** Containment ships first and its controls stay authoritative. The analytics email feature switches on only after containment has been verified.

## 1. What each branch brings

| | Containment (Codex, 2 commits, 65 files) | Analytics (3 commits, 32 files) |
|---|---|---|
| Backend | Closes the Price Index, live-rate memory and catalogue paths; requires the transient-quote marker; analytics rows drop hotel amounts and quote totals | Verified-email lookup on the Users row, **inactive** until IAM permission + `GV_ANALYTICS_STORE_EMAIL=on` |
| Frontend | Results exist only in the current page; handoff and saved trips carry route and dates only | Consent-gated GA4 loader (`runtime/ga4.js`) on 15 pages + React layout; privacy paragraph |
| Ops | Collector and catalogue scripts closed | GA4 report tool |

Files both branches touched:

| File | Result |
|---|---|
| `backend/lambda.js` | Different lines; merged cleanly |
| `backend/services/analytics/analytics-v1.js` | Containment edits `recommendation()`, `candidates()` and `parseFeedback()`; analytics edits `config()`, `mergeUser()` and `identify()`. Merged cleanly; both sets of behaviour are tested |
| `booking.html`, `index.html`, `multi-city-trip.html`, `results.html` | Containment script changes + the GA4 tag line. Merged cleanly, but the combined bytes need a new recorded entry in `ops/frontend/page-layout.json` (owner approval) |
| `ops/frontend/page-layout.json`, `scripts/run-tests.mjs` | Additive on both sides |

Containment controls preserved: no hotel prices are written to analytics (the email feature adds only `email`, `emailSource` and `emailUpdatedAt` to the Users row). GA4 receives no prices and no query strings. Neither branch reads `PI#city`, `MEM#hotel` or the catalogue prefixes.

## 2. Combined regression results (offline, no supplier calls)

| Group | Result |
|---|---|
| repo, backend (58), web (5), account (7), providers (6), release (6) | PASS |
| frontend | PASS (the 4 combined pages recorded as owner-approved, 2026-12-02); full `npm test`: 90 commands across 5 groups pass |
| browser (31 tests, Chrome, after `npm run build:web`) | PASS |
| `hotel-containment`, `analytics-v1`, `analytics-email`, `analytics-9a`, `ga4-tag` | PASS |

## 3. Production baseline (read-only, 2026-12-02)
- The function URL serves **`$LATEST`**; the function has no aliases. `$LATEST` CodeSha256 `6UlPyUcF…pv4=` equals **V35** (`main-0274a5e`, availability first on), on `nodejs24.x`.
- Website live commit `2c563c4` (built 2026-11-30).
- Active Nuitée-related settings: `PRICE_INDEX_STORAGE=on`, `PRICE_INDEX_PLANNING=on`, `FARE_MAP_OPPORTUNITY_CATALOGUE=on` (+ bucket/prefix), `FARE_MAP_BEST_USE_TOPUP=on`, `NUITEE_*`. Containment removes the first four groups.
- **V35 and every earlier version are not compliant rollbacks.** They reopen the restricted paths. Rollback is the containment pause switch (section 5).

## 4. Deployment order (each stage needs the grouped approval in section 6)

**Stage 0. Land the code.**
1. Record the 4 page approvals.
2. Push `gv-release-containment-analytics` and open the PR into `main`. Review, then merge.
3. Run the tests on a clean `main` checkout.

**Stage 1. Containment, with analytics inactive.** Follow [GV-HOTEL-COMPLIANCE-002.md](../recs-v2/GV-HOTEL-COMPLIANCE-002.md) "Deployment after approval" exactly. Build both packages from `main`; no CI fixtures.
1. Re-check that production is still V35's hash, and stop if not.
2. Apply the IAM fence `GVHotelComplianceContainment` (deny `PI#city`/`MEM#hotel` and the catalogue prefixes) to the 3 roles. Park the two old verification pilots at zero concurrency.
3. Upload the Lambda code and check its hash.
4. Update the settings: remove the Price Index, catalogue, verification-stay-cost and top-up settings, and set `FARE_MAP_SHOW_ESTIMATES=false`. `GV_ANALYTICS_STORE_EMAIL` is **not** added yet. Publish a version.
5. Deploy the website package straight after the Lambda, because the backend needs the new client's transient-quote marker. The GA4 tag goes live with this package, consent-gated. Sending this package without the GA4 tag would need a separate build; say so if you want that.
6. Verify containment as in Codex's step 5, without supplier calls. Then check the GA4 banner, that nothing is sent before Allow, and GA4 Realtime after Allow. Then run `node ops/analytics/ga4/ga4-report.mjs --days 7`.

**Stage 2. Activate email storage** (only after Stage 1 has been verified).
1. Add the inline policy `GVAnalyticsVerifiedEmail`, which allows `cognito-idp:AdminGetUser` on `arn:aws:cognito-idp:us-east-2:216241083409:userpool/us-east-2_gr7p2ySyA`, to `globevoy-recommendations-role-tdjd59uh`.
2. Add `GV_ANALYTICS_STORE_EMAIL=on` using the same read, merge and revision-guarded pattern as containment step 3. Change no other values, then publish a version.
3. Verify with the owner's registered test account. Run one signed-in search; the Users row gains `email`, `emailSource` and `emailUpdatedAt`, and `loginCount`/`searchCount` grow normally. CloudWatch has no `lookup-failed` lines. Searches rows contain no `@` and no hotel amounts.

## 5. Rollback (compliant only)
| Problem | Action |
|---|---|
| Containment regression | Set `GV_HOTEL_RECOMMENDATIONS_PAUSED=on` (generated-tour routes return a no-store 503). Keep the IAM fence and the contained frontend. **Never** restore V35 or the old site ZIP |
| Email feature problem | Remove `GV_ANALYTICS_STORE_EMAIL`, then delete the `GVAnalyticsVerifiedEmail` policy. Stored emails stay; removing them is a separate approval |
| GA4 problem | Rebuild the site from `main` with the GA4 commit reverted (`git revert` of ce50f1c's page and layout changes) and redeploy. Visitors who declined stay untracked in the meantime |

Data: nothing is deleted. Permanent cleanup of restricted rows and objects remains a separate assignment.

## 6. Grouped approvals required
1. **Repository:** record the 4 combined-page approval entries; push the integration branch and open the PR; merge into `main`.
2. **Stage 1, production:**
   - IAM fence on 3 roles;
   - pilot concurrency set to 0;
   - Lambda code + settings update + publish;
   - Amplify website deployment (containment + GA4).
3. **Stage 2, production:** the `AdminGetUser` IAM policy and `GV_ANALYTICS_STORE_EMAIL=on`, after Stage 1 has been verified.
