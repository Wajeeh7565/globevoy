# GA4 Data API: one-time setup for `ops/analytics/ga4/ga4-report.mjs`

Each step that creates a credential or grants access needs the owner's approval. Nothing here was done automatically.

## Option A: your own Google login (quickest for the demo, no key file)
1. Install the Google Cloud CLI: https://cloud.google.com/sdk/docs/install
2. In https://console.cloud.google.com, pick or create a project (e.g. `globevoy-analytics`). Then open APIs & Services > Library > **Google Analytics Data API** > Enable.
3. Make sure your Google account can see the property in GA4 (any role; Viewer is enough).
4. Log in:
   ```powershell
   gcloud auth application-default login --scopes="https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/analytics.readonly"
   gcloud auth application-default set-quota-project globevoy-analytics
   ```
5. Get the **numeric property id** from GA4 > Admin > Property details (not the `G-…` id).

## Option B: service account (for a later scheduled job)
1. Do Option A step 2.
2. IAM & Admin > Service accounts > Create, e.g. `ga4-reader`. Grant it **no** Cloud roles.
3. Keys > Add key > JSON. Save it **outside the repo**, e.g. `C:\Users\<you>\.secrets\ga4-reader.json`. The `.gitignore` also blocks common key names.
4. GA4 > Admin > Property access management > + > add `ga4-reader@<project>.iam.gserviceaccount.com` as **Viewer**.
5. Set the key path in the shell: `$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\<you>\.secrets\ga4-reader.json"`

## Run
```powershell
npm install --prefix ops/analytics/ga4
node ops/analytics/ga4/ga4-report.mjs --property 123456789 --days 7
node ops/analytics/ga4/ga4-report.mjs --property 123456789 --days 30
```
Error messages name the fix: `NO_CREDENTIALS`, `PERMISSION_DENIED` (add the Viewer role), `API_DISABLED`, `NOT_FOUND` or `INVALID_ARGUMENT` (wrong id), `QUOTA`, `AUTH_EXPIRED`. Empty tables mean the property collects nothing yet, which usually means no tag.
