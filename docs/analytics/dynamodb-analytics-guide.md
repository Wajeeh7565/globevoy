# DynamoDB analytics: reading the tables, user emails, and the Dec 2 demo

Tables (us-east-2): `globevoy-analytics-searches` (key `searchId`) and `globevoy-analytics-users` (key `userId`). Code: `backend/services/analytics/analytics-v1.js`. Both tables are written only when the Lambda setting `GV_ANALYTICS=on`.

## 1. What L, M, S and N mean
The console's "DynamoDB JSON" view tags each value with its type:

| Tag | Type | Example |
|---|---|---|
| `S` | String | `{"S": "YYZ"}` |
| `N` | Number, sent as text | `{"N": "3"}` |
| `BOOL` | true or false | `{"BOOL": true}` |
| `NULL` | empty | `{"NULL": true}` |
| `L` | List (array) | `{"L": [{"S":"a"},{"S":"b"}]}` |
| `M` | Map (object) | `{"M": {"city": {"S":"Lisbon"}}}` |
| `SS` | String set (unique strings) | `{"SS": ["CAD","USD"]}` |

To make it easier to read, open an item in the console and switch off the **"View DynamoDB JSON"** toggle. The console then shows plain JSON. `ops/analytics/export-searches.py` also writes plain CSV and JSON.

## 2. Users row fields
| Field | Meaning |
|---|---|
| `userId` | `u_` + HMAC(Cognito sub, secret key). Stable per Cognito account; the raw sub is never stored |
| `email` | **New, off by default.** The account email as Cognito has it, stored only if Cognito marks it `email_verified`. Read server-side |
| `emailSource`, `emailUpdatedAt` | Always `cognito-verified`, and when the email was stored |
| `firstSeenAt` / `lastSeenAt` | First and latest identify call |
| `loginCount`, `lastLoginAt`, `lastTokenIat` | Sign-in sessions (see section 4) |
| `searchCount` | Searches made while signed in |
| `bookingClicks` | Partner (flight or hotel) link clicks |
| `uniqueOrigins`, `currencies`, `activeMonths` | Sets of airport codes, currencies, and `YYYY-MM` months |
| `minBudgetBand` / `maxBudgetBand` | Budget **ranges** only, never the exact budget |
| `maxTravellers` | Largest party size searched |
| `linkedGuestIds` | Hashed guest ids from before sign-in |

## 3. Searches row fields
`createdAt`, `userId` (`g_…` guest or `u_…` user), `registered`, `originCode` (e.g. `YYZ`), **`originCity`** (the raw origin text the user picked, e.g. `Toronto (YYZ)`), `budgetBand`, `currency`, `travellers`, `algorithmVersion`, `settings`, `experimentId`, `latencyMs`, `recommendations[]` (each trip shown: cities, hotels, flights, planned vs verified price), `candidates[]` (up to 20 pool trips with live-check results), `liveChecks`, `liveCheckRounds`, `priceEvidence`, `tripsShown`, `liveCheckFailures`, `events[]` and `bookingClicks[]` (impressions, likes, clicks), `refreshes`, `serverOutcomes[]`, `browserOutcome`, `isShuffle` / `parentSearchId`, `expiresAt` (TTL, about 13 months).

**City name with airport code:** the city is **already stored** as `originCity` (`Toronto (YYZ)`) next to `originCode` (`YYZ`). The Users row keeps codes only. No change was needed.

**Large and redundant fields:**
- `candidates[]` (up to 20 trips) and `recommendations[]` make Searches items several KB. That is fine under DynamoDB's 400 KB item limit, but they dominate the size.
- `recommendations` is appended on every "show other" request.
- `recommendations[].flights/stays` repeat each trip's per-leg detail.
- `originCity` repeats `originCode`.

If size ever matters, the options are to keep only the top 5 candidates, or to drop per-leg `source`/`board` strings. No redesign was done here.

## 4. Why the login count can look wrong
- **A login is counted only when the user searches.** The browser sends the identify call from `trip-search.js` on the first search of a page, not at sign-in. A sign-in with no search shows up later or not at all, so the count trails the actual sign-in. That is one cause of the 1–2 minute delay.
- **Hourly token refresh counts as a login.** A new access token with a later expiry increments `loginCount`, so a 3-hour visit can count as several logins. The field really counts "sign-in sessions".
- **Console reads are eventually consistent.** A Scan in the console can be a second or two behind.
- **Lost updates under concurrency.** Identify uses get, merge and a full `PutItem`. Two calls at the same moment, such as two tabs, can overwrite each other's increment. Rare, but real.
- **Apparent duplicate user.** One row per Cognito account, keyed by HMAC(sub), so the same account cannot create two rows. Two rows for one person means **two Cognito accounts**: different sign-up emails, Google sign-in vs password sign-up (different subs), or a deleted and re-created account. With emails stored, this becomes visible.

## 5. Task 1: user emails (what changed)
**Before:** no email anywhere in analytics. The code comment said "Never stored: … emails". The identify call carries only the **access token**, which has no `email` claim. The frontend deliberately discards the ID token (`auth-session-705b-r3.js`). Nothing was partly implemented.

**Now:** the code flow is in place, but storage is off until two approvals (below).
1. The browser sends identify with the access token, as before. The frontend is unchanged.
2. `verifyAccessToken` checks the RS256 signature, issuer, client, scope and expiry.
3. If `GV_ANALYTICS_STORE_EMAIL=on` **and** the Users row has no email, `verified-email.js` calls Cognito `AdminGetUser` for the token's own user. It uses the Lambda IAM role. It keeps the email only if `email_verified=true` and the returned `sub` equals the token's `sub`.
4. The email is trimmed, lowercased and format-checked, then written to the Users row with the counts. It is never written to Searches.
5. Later identify calls carry the email forward and skip the lookup.

**Why this source:** Cognito is the system of record, so the email comes from neither the browser nor a request field. An email sent in the request body is ignored (tested). Existing ids and counts stay as they are. Missing emails fill in on each user's next signed-in search. There is still one row per user. No password, token, raw sub or consent flag is stored. Registration is not marketing consent.

**Failure modes:** if the lookup fails (missing IAM permission, Cognito timeout of 600 ms, unverified email), the analytics write still happens without an email. The log line reads `email: lookup-failed` and the lookup is retried on the next identify.

**Exposure:** `/api/analytics/identify` and `/api/trip-feedback` always return an empty 204. `export-searches.py` reads only the Searches table. `delete-user-analytics.sh` deletes the whole row, email included. **Do not** add the Users table to any shared export without removing `email`.

**Two approvals needed to turn it on (infrastructure changes, not done):**
1. Add to the Lambda role of `globevoy-recommendations`:
   `{"Effect":"Allow","Action":"cognito-idp:AdminGetUser","Resource":"arn:aws:cognito-idp:us-east-2:216241083409:userpool/<production pool id>"}`
2. Set the Lambda setting `GV_ANALYTICS_STORE_EMAIL=on` and deploy a package built from this branch.

**Files changed:**
- `backend/services/analytics/analytics-v1.js`: `config.storeEmail`, `verifiedEmail()`, `mergeUser` carries `email`, `identify` lookup.
- `backend/services/analytics/verified-email.js` (new).
- `backend/lambda.js` passes `lookupEmail`.
- `tests/backend/analytics-email.test.cjs` (new, 7 tests).

## 6. Five-minute demo (Dec 2)
1. **(1 min) Tables:** open `globevoy-analytics-users` in the console, switch off "View DynamoDB JSON" and explain L, M, S and N with the table in section 1.
2. **(1 min) City name:** open a Searches item and point at `originCity: "Toronto (YYZ)"` next to `originCode: "YYZ"`.
3. **(1.5 min) Emails:** show the data flow in section 5. Then run `node --test tests/backend/analytics-email.test.cjs` and point out that the verified email is stored, a browser-supplied email is ignored, an unverified email is not stored, and counts are preserved on backfill. Ask for the two approvals.
4. **(1 min) Login count:** walk through section 4.
5. **(0.5 min) GA4:** the repo has no GA4 tag. Run `node ops/analytics/ga4/ga4-report.mjs --property <id> --days 7` to show the clear `NO_CREDENTIALS` message. Ask Mehdi for the property id and Viewer access.

## 7. Likely questions
- **Do we store passwords?** No. Cognito holds credentials. We store only the verified email.
- **Can someone fake an email?** No. We ignore anything the browser sends and read it from Cognito for the signed-in account only.
- **Can we email these users?** Not on this basis. Registration is not marketing consent; that needs its own opt-in.
- **Why is Mehdi still not shown?** Emails appear after approval and deploy, on each user's next signed-in search.
- **Why two rows for one person?** Two Cognito accounts (section 4). Once emails are stored we can see which.
- **Is GA4 working?** Not from our code. We need Mehdi to confirm in the GA4 console whether data is arriving.
- **Does GA4 cost anything?** Standard GA4 and the Data API at our volume have no documented price. The quota is 200k tokens a day and we use about 60.
- **Daily ingestion job?** Only after the test script works against the real property.
