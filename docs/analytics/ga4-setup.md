# GA4: setup, Data API access and deployment

Property: **GlobeVoy Production**. Property ID `566694199`, measurement ID `G-9S8FY4GKGD`, web stream `16459194188`, site https://globevoy.com.

Each step that creates a credential, grants access or deploys needs the owner's approval. None of it has been done automatically.

## A. GA4 admin settings (do these before the tag goes live)
In GA4, go to Admin > Data streams > the web stream > Enhanced measurement (gear icon):
1. **Page views: open "Show advanced settings" and turn OFF "Page changes based on browser history events".** Our loader sends its own sanitised `page_view` on client-side navigation. Leaving this on would double-count pages and send raw URLs.
2. **Turn OFF "Site search".** It reads URL query parameters, and our results URLs carry search parameters.
3. **Turn OFF "Outbound clicks".** Partner booking links can contain fares, dates and supplier parameters.
4. Leave scrolls, file downloads, form interactions and video engagement on, or turn them off. None of them sends a URL query string, because the loader sets a cleaned `page_location`.

Then, still in Admin:

5. Data collection: leave **Google signals off**.
6. Data retention: 14 months.
7. Data filters: add an **Internal traffic** rule for your office IPs if you want team visits excluded.
8. Property access management: add viewers, either people or the service account in section C.

## B. Data API with your own Google login (quickest)
1. Install the Google Cloud CLI from https://cloud.google.com/sdk/docs/install. Then open a new PowerShell window and check it:
   ```powershell
   gcloud --version
   ```
2. Create or choose a Cloud project at https://console.cloud.google.com/projectcreate, for example `globevoy-analytics`. Write down its **project ID**.
3. Enable the API: go to https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com, select the project at the top, and click **Enable**.
4. Log in with the Google account that can see the GA4 property. A browser window opens.
   ```powershell
   gcloud auth application-default login --scopes="https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/analytics.readonly"
   ```
5. Bill quota to your project:
   ```powershell
   gcloud auth application-default set-quota-project globevoy-analytics
   ```
6. Run the report. Property 566694199 is the default.
   ```powershell
   npm install --prefix ops/analytics/ga4
   ```
   ```powershell
   node ops/analytics/ga4/ga4-report.mjs --days 7
   ```
   ```powershell
   node ops/analytics/ga4/ga4-report.mjs --days 30
   ```

## C. Service account (later, for a scheduled job)
1. In the same project, open https://console.cloud.google.com/iam-admin/serviceaccounts and click Create. Name it `ga4-reader` and grant **no** Cloud roles.
2. Open the account, go to Keys > Add key > JSON, and save the file **outside the repo**, for example `C:\Users\<you>\.secrets\ga4-reader.json`.
3. In GA4, go to Admin > Property access management > + and add `ga4-reader@<project-id>.iam.gserviceaccount.com` with the **Viewer** role.
4. Point the script at the key:
   ```powershell
   $env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\<you>\.secrets\ga4-reader.json"
   ```
   Then run step B6.

Error messages tell you the fix:

| Message | What to do |
|---|---|
| `NO_CREDENTIALS` | Do B4 |
| `API_DISABLED` | Do B3 |
| `PERMISSION_DENIED` | The Google account or service account needs Viewer on the property |
| `SCOPE` | Redo B4 with `--scopes` |
| `QUOTA` | Wait for the reset |

Empty tables mean no data has arrived yet. Data takes 24–48 hours after the tag goes live.

## D. Frontend deployment (after approval)
What ships: `frontend/runtime/ga4.js`, a `<script>` tag on 15 classic pages, and the React layout. It loads only on `https://globevoy.com` and `https://www.globevoy.com`, and only after the visitor clicks **Allow**.
1. Merge the branch into `main` and push. The production packager refuses builds from commits that are not on `origin/main`.
2. Build the package. This deploys nothing.
   ```powershell
   $env:GLOBEVOY_MAPS_BROWSER_KEY="<restricted browser key>"; node ops/release/package-production.mjs
   ```
3. Deploy `.cache/production-site.zip` to Amplify app `dttux5e6ddtzb` with the usual release steps in docs/RELEASE.md.
4. Check:
   - open https://globevoy.com in a private window: the consent banner appears;
   - in DevTools > Network, filter on `collect`: no requests appear until you click Allow;
   - click Allow: requests go to `G-9S8FY4GKGD`, and `dl=` holds only the origin and path;
   - in GA4, Reports > Realtime shows you within a minute;
   - the staging site shows no banner and sends no requests.
5. Rollback: redeploy the previous package.
