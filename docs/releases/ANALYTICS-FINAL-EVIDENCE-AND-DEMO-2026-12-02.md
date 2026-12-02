# GV-ANALYTICS final evidence and Dec 2 demo

Production now runs Lambda **version 37** (`$LATEST`, code `luP99+zh…lPek=`, main 3b0a292 backend) and website **10d77ce** (Amplify job 277). Stage 1 evidence: [STAGE1-EVIDENCE-2026-12-02.md](STAGE1-EVIDENCE-2026-12-02.md).

## 1. What is live
| Item | State |
|---|---|
| Hotel containment (GV-HOTEL-COMPLIANCE-002) | Live. IAM fence on 3 roles; Price Index, catalogue and top-up settings removed; old pilots at 0 concurrency |
| GA4 tag G-9S8FY4GKGD | Live on globevoy.com only, after "Allow". Every hit's URL and referrer cleaned (hotfix 59ad6e8, Amplify job 277) |
| Verified email on `globevoy-analytics-users` | Live. Version 37 with `GV_ANALYTICS_STORE_EMAIL=on`; IAM `GVAnalyticsVerifiedEmail` allows only `cognito-idp:AdminGetUser` on pool `us-east-2_gr7p2ySyA` |
| Recommendation behaviour | V35 settings kept (availability first on), except the containment removals |

## 2. Stage 2 verification (owner's signed-in search: Toronto, C$2,000 → Lisbon C$1,366)
| Check | Result |
|---|---|
| Users table | 3 rows before and after; **no duplicate** |
| Owner's row `u_62ff15c0…` | `email` set (lowercase, verified in Cognito), `emailSource: cognito-verified`, `emailUpdatedAt 2026-12-02T02:50:14Z` |
| Counts kept | loginCount 2 → **3**, searchCount 6 → **7**; `firstSeenAt 2026-11-28` unchanged; all earlier fields present |
| Other users | unchanged; no email yet (each fills in on their next signed-in search) |
| Searches row `s_1f5ecee…` | userId `u_62ff15c0…`, registered, `originCode YYZ`, `originCity "Toronto (YYZ)"`, band `2000_3000`, 1 trip (lisbon-pt), 5.7 KB |
| No email on Searches | `@` not present |
| No hotel amounts | stays carry only board/city/hotel/live/nights/provider/rating/refundable/source; `verified` has flight fields only; candidates have no `plannedUsd` |
| CloudWatch (30 min) | 0 `lookup-failed`, 0 errors or AccessDenied; `analytics_v1 … status: recorded` |
| Supplier requests | Only the owner's own search. I made none |

## 3. Restricted hotel data protection (read-only counts; nothing deleted)
| Item | Baseline at deploy (02:33) | After the owner's search |
|---|---|---|
| `PI#city` items / newest timestamp | 467 / 2026-11-28 | **467 / 2026-11-28** |
| `MEM#hotel` items | 1 | **1** |
| S3 `opportunities/` versions | 0 | **0** |
| S3 `opportunities-firstrun/` newest version | 2026-11-30 16:19 | **2026-11-30 16:19** |

## 4. GA4: is it receiving data?
**Yes.** A visit from the app's built-in browser (a normal desktop browser), with Allow clicked, appeared in the GA4 **Realtime** API for property 566694199 within a minute: `first_visit`, `session_start` and `page_view`, Canada/desktop, "About GlobeVoy". Measurement ID, stream and property are therefore correct and connected end to end.

Why the owner's own visit did not appear:
- **The "No data received from your website yet" notice** on the stream page lags. It can stay for up to 24–48 hours after the first hits, even while Realtime works. Check **Reports → Realtime** instead.
- **The browser may block Google Analytics.** Common blockers: uBlock or other ad blockers, Brave shields, Edge "Strict" tracking prevention, Firefox Enhanced Tracking Protection (strict), and some antivirus web shields. In DevTools → Network, filter on `collect`. No request after Allow, or a request marked *blocked*, means the browser stopped it.
- **Headless test traffic is filtered by GA4 as bots** (my automated checks earlier).
- **The visit may predate the tag.** A consent click before Amplify job 276 finished cannot have sent anything.

**Standard reports and the Data API script** (`ga4-report.mjs --days 7`) still return empty tables. That is expected: GA4 processes daily data with a 24–48 h delay. The quota check shows 199,982 tokens left today. Re-run tomorrow:
```powershell
node ops/analytics/ga4/ga4-report.mjs --days 7
```

## 5. Rollback (compliant)
| Problem | Action |
|---|---|
| Email storage | Remove `GV_ANALYTICS_STORE_EMAIL` (read, merge and revision guard), then delete the inline policy `GVAnalyticsVerifiedEmail`. Stored emails stay (deleting them needs separate approval) |
| GA4 | Redeploy a site built from `main` with the GA4 commits reverted. Containment files stay |
| Containment regression | `GV_HOTEL_RECOMMENDATIONS_PAUSED=on`. **Never** V35/old site zip (they reopen restricted Nuitée paths) |

## 6. Five-minute demo for Vamsi
1. **(1 min) What shipped today:** the containment release, GA4, and verified emails, all approved, deployed and verified. No restricted Nuitée data path is open: show the table in section 3.
2. **(1.5 min) DynamoDB:**
   - open `globevoy-analytics-users` in the console and turn off "View DynamoDB JSON";
   - on the owner's row, point to `email`, `emailSource: cognito-verified`, loginCount 3 and searchCount 7 (counts preserved), and one row per person;
   - say: the email comes from Cognito for the verified sign-in, never from the browser; no passwords or tokens are stored; registration is not marketing consent.
3. **(1 min) City names:** open the newest Searches row and show `originCity "Toronto (YYZ)"` next to `originCode "YYZ"`, and Lisbon in the recommendations. Point out that there are no hotel prices in it any more (containment).
4. **(1 min) GA4 live:**
   - open globevoy.com in a browser without an ad blocker and click **Allow** on the banner;
   - show GA4 → Reports → Realtime: the visit appears;
   - then mention that Decline sends nothing, and that only cleaned page addresses are sent: no budgets, no search details, no emails.
5. **(0.5 min) Data API:** run `node ops/analytics/ga4/ga4-report.mjs --days 7`. Explain that the tables fill after GA4's 24–48 h processing and a daily job can come next.

**Likely questions**
- *Why did Mehdi or I see "No data received"?* That notice lags. Realtime shows data, and ad blockers stop GA4 entirely.
- *Why do the other two users have no email?* Each one fills in on that user's next signed-in search.
- *Is the login count accurate now?* It counts sign-in sessions recorded on a search. Refreshed tokens count as a new session (see `docs/analytics/dynamodb-analytics-guide.md`).
- *What if Cognito is slow?* The analytics write continues without an email and tries again next time. Searches are never affected.
- *Can we roll back?* Yes, with the switches in section 5, without reopening restricted data.
