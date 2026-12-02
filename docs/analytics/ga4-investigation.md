# GA4 investigation (GV-ANALYTICS, for the Dec 2 meeting)

Status date: 2026-12-01. "Confirmed" means checked in this repo or on an official Google page. "Assumption" means not verified yet.

## 1. Is GA4 already on the site?

**Confirmed (repo):** no. Searches of `frontend/` (classic site: pages, scripts, runtime) and `web/` (Next.js source) found no `gtag(`, no `googletagmanager.com`, no `G-XXXXXXXX` measurement id and no `GTM-` container. The privacy page mentions analytics in general terms only. The repo has no Google tag.

**Assumption:** Mehdi sees "GlobeVoy" in Google tools. That is probably **Google Search Console**, which tracks Google search impressions and clicks with no tag on the site, or a GA4 property that someone created but never tagged. One of these may also be true:
- the tag was added outside the repo (Amplify custom headers or snippet injection, or Cloudflare Zaraz);
- the tag is on a different site, such as a landing page.

**How to settle it (2 minutes, needs Mehdi's Google login):** open the GA4 property, go to Admin > Data streams > the web stream and check "Data collection active in the past 48 hours". Also open globevoy.com in Chrome DevTools > Network and filter on `collect?v=2`. No requests means no GA4 tag is running.

**Update 2026-12-01:** the owner created the property **GlobeVoy Production** (ID 566694199, measurement ID G-9S8FY4GKGD, stream 16459194188). The consent-gated loader is `frontend/runtime/ga4.js`, and the setup and deployment steps are in [ga4-setup.md](ga4-setup.md).

Before this update the note said: property and stream **not accessible from here.** No Google credentials exist on this machine. We need the numeric property id from Admin > Property details.

## 2. What GA4 collects

| Data | Automatic once the tag is installed | Needs custom events |
|---|---|---|
| Visitors (active users, new users), sessions, engagement time and engagement rate | Yes (`first_visit`, `session_start`, `user_engagement`) | |
| Page views and top pages | Yes (`page_view`, enhanced measurement) | Single-page app route changes need history-change page views (on by default in enhanced measurement) |
| Scrolls, outbound clicks, site search, file downloads, form starts | Yes, if each enhanced-measurement toggle is on | |
| Traffic source, medium, campaign, referrer | Yes | UTM tags on our own links |
| Country, region, city (from IP; GA4 does not store the IP) | Yes | |
| Device category, browser, OS, screen size | Yes | |
| A trip search, budget band, origin airport, "book" click, signed-in vs guest | **No** | Custom events (`search`, `select_trip`, `partner_click`) with non-PII parameters |
| Age and gender | Only with Google signals, and the API thresholds it | |

Docs: [automatically collected events](https://support.google.com/analytics/answer/9234069), [enhanced measurement](https://support.google.com/analytics/answer/9216061), [Data API dimensions & metrics](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema).

## 3. Cost and limits

- **GA4 standard is free.** Analytics 360 is the paid tier.
- **Data API quotas, standard property** ([official quotas page](https://developers.google.com/analytics/devguides/reporting/data/v1/quotas), confirmed 2026-12-01):
  - 200,000 core tokens per property per day;
  - 40,000 per property per hour;
  - 14,000 per project per property per hour;
  - 10 concurrent requests;
  - 10 server errors per project per property per hour;
  - 120 potentially thresholded requests per hour.

  Most requests cost 10 tokens or fewer. Daily quotas reset at midnight Pacific time. When a quota runs out, the API returns `429 RESOURCE_EXHAUSTED`. Our test script makes 6 requests per run, so a daily job is far inside these limits.
- **Price of the Data API:** the official pages list no charge, and the API is used through quota, not billing. **Assumption:** pulling our aggregated reports costs nothing. Google documents no per-request price for the standard tier. BigQuery export is separate and can cost money; we do not need it.
- Other limits: GA4 keeps event-level data for 2 or 14 months (the [data retention setting](https://support.google.com/analytics/answer/7667196)). Standard aggregated reports are not affected by it. Data processing can take 24–48 hours. A standard property has 50 event-scoped and 25 user-scoped custom dimensions ([limits](https://support.google.com/analytics/answer/10075209)).

**Can we pull aggregated data programmatically at no cost?** Yes. Use the GA4 **Data API** (`runReport`) with the official Node client [`@google-analytics/data`](https://googleapis.dev/nodejs/analytics-data/latest/). Our script is `ops/analytics/ga4/ga4-report.mjs`.

## 4. GA4 vs our DynamoDB analytics

| | GA4 | DynamoDB (`globevoy-analytics-*`) |
|---|---|---|
| Question it answers | Who visits, from where, on what device, which pages | What each search asked for, what we recommended, live vs estimated price, clicks, registered users |
| Granularity | Aggregated and sampled or thresholded; no per-user rows we can join | One row per search and one row per signed-in user |
| Collection | Browser tag, so ad blockers and consent choices drop some visits | Our Lambda, server-side, sees every API call |
| Personal data | Must contain **none** (Google policy) | Hashed user id; verified email on the Users row only (see dynamodb-analytics-guide.md) |
| Cost | Free | DynamoDB on-demand, a few cents |

They complement each other. GA4 answers marketing and traffic questions. DynamoDB covers product and recommendation quality.

## 5. Authentication and permissions for the Data API

Confirmed from the [client-library quickstart](https://developers.google.com/analytics/devguides/reporting/data/v1/quickstart-client-libraries):
1. Enable the **Google Analytics Data API** in a Google Cloud project.
2. Authenticate with Application Default Credentials (ADC). There are two ways:
   - **a user login:** `gcloud auth application-default login --scopes="https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/analytics.readonly"`;
   - **a service account:** set `GOOGLE_APPLICATION_CREDENTIALS` to its JSON key.
3. The identity must have access to the GA4 property. For a service account, add its `…@….iam.gserviceaccount.com` email under GA4 Admin > Property access management with the **Viewer** role. Viewer is enough for reports and is the least privilege. This follows Google's [access management help](https://support.google.com/analytics/answer/9305788). The fetched quickstart did not show the service-account role, so treat Viewer as standard practice rather than verified.

The step-by-step guide is in [ga4-setup.md](ga4-setup.md).

## 6. Privacy

- Never send emails, names, phone numbers, Cognito sub, or our `u_` user ids to GA4. Google's terms prohibit PII ([best practices](https://support.google.com/analytics/answer/6366371)). Also keep emails out of URLs, page titles and query strings, because GA4 records the page URL.
- If custom events are added later, use only budget **bands**, airport codes and trip roles, the same coarse values the DynamoDB tables already use.
- Turn on Consent Mode when adding the tag. Add GA4 to the privacy page as a named processor.
- Registration is not marketing consent. Neither system stores a consent flag.

## 7. Recommendation

1. Settle whether a tagged property exists (section 1).
2. If none exists, add the GA4 tag to the classic site and the Next.js app as a separate, reviewed change. This is not in this branch.
3. Run `ga4-report.mjs` against the property once access is granted.
4. Only then consider a daily ingestion job.
