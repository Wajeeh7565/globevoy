# GV-BOOK-001 • Selected trip handoff hotfix

**Local candidate only. Production remains unchanged.** This is a patch for the classic site on main at `9a6d7749ab8614cee4bf44e33eeb01a89540ab92`. The separate session's `codex/gv-book-001` commit `8d6dce993f4db81613a87fdf0f8f998f9339873b` was unavailable locally and the remote did not serve that object. Its coverage remains unverified.

## Production finding

I retrieved the public homepage, results, multi-city itinerary, booking markup and referenced scripts over HTTPS. The four changed JavaScript assets matched main byte for byte. The deployed pages include release metadata, so the hotfix leaves HTML untouched. The homepage loads trip-search with gv2-1 and the other pages use gv56-public-1. Their trip-search content hashes matched. CloudFront returned public, max-age=0, s-maxage=31536000. A www itinerary request redirected with HTTP 301 to the apex, retaining the snapshot and handoff parameters. No script mismatch or redirect loss appeared in these samples.

In the deployed code, results.js writes a snapshot while rendering a card. trip-search.js derives a public portfolio ID from the offer and the analytics guest ID in localStorage. If that ID cannot be persisted, the next page generates another. trip-handoff.js recomputes the ID, rejects even a matching tour carried in the tab, and itinerary.js displays the reported error. Removing only the guest ID between pages reproduced the failure. The older offer key also omits some passenger and evidence fields.

Authenticated portfolios depend on the account subject. When both stores rejected writes but the member session was readable, the one-use window.name copy got the itinerary through. Booking then failed because the itinerary consumed that copy. Clearing window.name at navigation under the same constraints reproduced the earlier itinerary error too. These tests establish reproducible causes. They cannot reveal which browser condition applied to the original customer session.

## Browser replay

Chromium used the downloaded page markup and production script bytes or the four replacement scripts, with all network exits intercepted. The release configuration, Cognito sessions, search responses and signing material were offline fixtures. No real provider, customer session, search quota, booking or payment was used.

| Same-tab case | Production code | Candidate |
|---|---|---|
| Guest with ordinary storage | Passed | Passed |
| Guest with localStorage blocked | Itinerary failed | Passed |
| Guest with both stores rejecting writes | Itinerary failed | Passed |
| Guest with both storage APIs unavailable | Itinerary failed | Passed |
| Guest with analytics ID removed between pages | Itinerary failed | Passed |
| Member with ordinary storage | Passed | Passed |
| Member with localStorage blocked | Passed | Passed |
| Member with stores rejecting writes | Booking failed | Passed |
| Member with stores rejecting writes and window.name cleared | Itinerary failed | Passed |

The test submits a search and switches from Balanced Experience to the same-route Comfort Upgrade. It checks C$1,630.62, Comfort House, three adults in two rooms, legs, hotels, the selected option and unchanged booking evidence. It checks signed evidence requests, one search, both intercepted outbound destinations, and reload/back under restrictions. It also exercises unrelated tabs, account changes, sign-out, damaged copies, changed passengers, lost guest proof and mismatched IDs. Partner fulfillment beyond the intercepted outbound click is outside this test.

## How to integrate

1. Compare the four files below against the separate booking worktree. Use the source patch on a clean integration branch. Run `git apply --check GV-BOOK-001.patch` before applying. Resolve overlaps manually, preserving that branch's booking UI, validated partner links, quote verification and newer rules. Never copy an older site over that branch.
2. Keep trip-search.js responsible for the details URL, account identity and existing explicit browser saves. In results.js prepare a per-selection snapshot after quote verification, then back up the active offer and recheck identity at click. In trip-handoff.js validate the complete serialized offer, random nonce and current principal on each load. In itinerary.js carry that exact selection on to booking. The booking page already calls the shared loader. New flows skip the legacy unscoped session and route-reconstruction paths.
3. Keep the existing account authorization and signed quote checks. The SHA-256 digest detects substitution and binds the selection to its original context. It cannot authenticate a user, authorize a booking, or make an expired price live. The account subject and guest proof stay out of the URL. New selections use one replaceable tab slot and same-origin history state. A storage-restricted guest can proceed via history alone. Browser history may retain a copy of the offer. A tab with no accessible storage, history state or valid member session cannot recover protected content. Different browsers or users cannot use the URL as a share link.
4. With the repository dependencies installed, run `npm run test:repo`, `npm test` and `GLOBEVOY_TEST_BROWSER_PATH=/usr/bin/chromium node --test tests/frontend/booking-handoff-browser.test.cjs`. Repeat the legacy save, pricing, account and provider tests on the merged release. Verify Safari, Firefox and real mobile devices before public rollout. This run used desktop Chromium and mobile viewport emulation.
5. Only after explicit approval, recheck the live hashes against the inventory. If they differ, rebase and retest. Package the four script changes together into the current complete release with its existing configuration. The overlay ZIP alone is not a deployable Amplify site. Refresh the CDN for all four paths and their query variants. Verify the served bytes on all three pages and from the homepage before testing with fresh tabs. Existing open results tabs may need a refresh.
6. For rollback, revert the complete coordinated release or restore the four pre-change files from the verified rollback overlay against that same baseline. Refresh caches and compare the served hashes with the inventory again. New temporary selection IDs are not readable by old scripts. Reopen results after rollback. No data migration, IAM edit, production deployment or server change is included.
