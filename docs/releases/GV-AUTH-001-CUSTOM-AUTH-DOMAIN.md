# GV-AUTH-001: GlobeVoy-branded sign-in domain (`auth.globevoy.com`)

Request (Nov 30 meeting, Mehdi and Vamsi): replace the visible `globevoy-prod-083409.auth.us-east-2.amazoncognito.com` with `auth.globevoy.com`. No redesign, no new user pool. **Nothing below has been applied yet.**

## 1. Current production (read-only, 2026-12-02)
| Item | Value |
|---|---|
| User pool | `us-east-2_gr7p2ySyA` "globevoy-production-users": 6 users, email as username, email auto-verified **by code** (`CONFIRM_WITH_CODE`), recovery by verified email, Cognito default email sender, deletion protection ACTIVE, tier LITE |
| Domain | prefix `globevoy-prod-083409`, ACTIVE, **ManagedLoginVersion 1 (classic Hosted UI)**, CloudFront `d1lcia0inyjsq.cloudfront.net`. No custom domain |
| App client `h41vnimofe8dq3rsprjqg7aom` | public (no secret); flow `code`; scopes `openid email profile globevoy/trips.write`; callbacks `https://globevoy.com/auth-callback.html`, `https://www.globevoy.com/auth-callback.html`; sign-out `https://globevoy.com/index.html`, `https://www.globevoy.com/index.html`; refresh token 30 days |
| Classic branding | Client-level UI customization (CSS 1,850 chars + logo). It belongs to the client, not the domain, so it carries over unchanged |
| Route 53 `globevoy.com` (Z048973415KQJW7S47U7F) | apex A alias → Amplify CloudFront (Cognito requires an apex A record: present); `www` CNAME; Zoho MX/SPF/DKIM/verification TXT; SES DKIM CNAMEs; 2 ACM validation CNAMEs; Google site verification. **No `auth` record** |
| ACM us-east-1 | no certificates |
| Backend | no reference to the login domain. JWTs are checked against issuer `https://cognito-idp.us-east-2.amazonaws.com/us-east-2_gr7p2ySyA`, which **does not change** with a custom domain |

## 2. Code change (branch `gv-auth-001-custom-domain`, off `main` 10d77ce)
| File | Change |
|---|---|
| `ops/release/production-frontend-policy.mjs` | Approved login domain is now `https://auth.globevoy.com`. The prefix domain stays approved as the fallback (`approvedAuthDomains`). Pool, client and issuer are unchanged and still checked exactly |
| `frontend/runtime/environment-policy.js` | The browser policy accepts the host `auth.globevoy.com` exactly, in addition to the Cognito prefix pattern. Look-alike hosts fail closed |
| `ops/release/package-production.mjs` | `GLOBEVOY_PRODUCTION_COGNITO_DOMAIN` may be `https://auth.globevoy.com` |
| `ops/release/verify-production-frontend.{mjs,py}` | The artifact scanner allows only the two approved login domains |
| `docs/RELEASE.md` | Package command uses `https://auth.globevoy.com`; fallback noted |
| `tests/release/auth-custom-domain.test.mjs` (new, registered) | Approved domains only; look-alikes rejected; authorize, token and logout endpoints on `auth.globevoy.com`; callbacks and logout redirects unchanged; client and issuer unchanged; code flow + PKCE S256 retained |

Not changed: backend, Lambda, OAuth flow, PKCE, token storage, callbacks, analytics (verified email, GA4 consent), Nuitée containment.

Offline results: `npm test` 90/90; account 7; providers 6; release 7 (with the new test); web 5; browser 5 commands (31 tests) on the development build **and** on the production-fixture package, which carries `auth.globevoy.com`.

## 3. AWS changes (one grouped approval)
All changes are additive. Nothing is deleted. The prefix domain stays active on the same pool. Zoho and other DNS records are untouched.

| # | Change | Command outline |
|---|---|---|
| A1 | ACM certificate **in us-east-1** for `auth.globevoy.com`, DNS validation | `aws acm request-certificate --region us-east-1 --domain-name auth.globevoy.com --validation-method DNS` |
| A2 | Route 53: **add** the ACM validation CNAME (`_xxxx.auth.globevoy.com`) | `change-resource-record-sets` with `CREATE` only; wait for `ISSUED` |
| A3 | Cognito custom domain on the **same** pool, **classic** Hosted UI | `aws cognito-idp create-user-pool-domain --region us-east-2 --user-pool-id us-east-2_gr7p2ySyA --domain auth.globevoy.com --custom-domain-config CertificateArn=<A1> --managed-login-version 1` |
| A4 | Route 53: **add** A + AAAA alias `auth.globevoy.com` → the CloudFront target returned by A3 (alias zone `Z2FDTNDATAQYW2`) | `CREATE` only |
| A5 | Wait until the domain is `ACTIVE` and DNS resolves (CloudFront can take up to about an hour) | `describe-user-pool-domain --domain auth.globevoy.com` |
| A6 | Check the Hosted UI before any website change | `https://auth.globevoy.com/login?client_id=h41vnimofe8dq3rsprjqg7aom&response_type=code&scope=openid+email+profile+globevoy/trips.write&redirect_uri=https://globevoy.com/auth-callback.html` shows the GlobeVoy classic branding with a valid certificate |

The app client's callback and logout URLs point at globevoy.com, not at the Cognito domain, so **no client change is needed**. Cost: ACM public certificate free, Cognito custom domain no extra charge, Route 53 a few cents.

## 4. Website deployment (same approval, after A6 passes)
1. Push the branch, open a PR, wait for green CI, merge into `main`.
2. Build with `GLOBEVOY_PRODUCTION_COGNITO_DOMAIN=https://auth.globevoy.com` (otherwise the docs/RELEASE.md command). The scanner must pass; `verify-live-ancestry` against the live site must report PASS.
3. Upload to Amplify `dttux5e6ddtzb`/`main`.

The Lambda is not touched (it stays version 37, `$LATEST`).

## 5. Verification after deployment (owner's test account; no supplier calls needed)
| Flow | How |
|---|---|
| Existing user sign-in | Sign in from globevoy.com. The address bar shows `auth.globevoy.com`, and the password is accepted |
| Sign-up + email verification | New address → code email from Cognito → confirm → returns to `auth-callback.html` signed in |
| Password recovery | "Forgot password" on `auth.globevoy.com` → code → new password → sign-in |
| Logout | Sign out → `auth.globevoy.com/logout` → back to `index.html`; the session is gone |
| Token and session | My Trips and the account page work; the backend accepts the token (same issuer) |
| Callback on `www` | Repeat a sign-in from `www.globevoy.com` |
| Unchanged | Analytics Users row still updates (email kept); GA4 banner and consent work; containment settings unchanged |

Note: the Hosted UI session cookie is per domain. Users signed in on the old domain sign in once more on `auth.globevoy.com`. Their accounts and passwords are unchanged.

## 6. Rollback (no older releases)
1. **Website:** rebuild the **current** `main` with `GLOBEVOY_PRODUCTION_COGNITO_DOMAIN=https://globevoy-prod-083409.auth.us-east-2.amazoncognito.com` (still approved) and upload. Sign-in returns to the prefix domain. Containment, analytics and GA4 stay as they are.
2. **AWS (optional, separate approval):** the custom domain, alias records and certificate can stay in place unused, or be removed later.
3. The prefix domain is never removed, so it is always available.

## 7. Deployment evidence (2026-12-02, owner approval "Approve all")
| Step | Result |
|---|---|
| A1 ACM (us-east-1) | `arn:aws:acm:us-east-1:216241083409:certificate/4f19cf4e-ffd4-4e59-a249-973524b256f4`, **ISSUED**, valid to 2027-06-18 |
| A2 Route 53 | CREATE CNAME `_3799d9869b8e87a7ad78a89b5693b6e6.auth.globevoy.com` → ACM validation. No other record changed |
| A3 Cognito | Custom domain `auth.globevoy.com` on pool `us-east-2_gr7p2ySyA`, ManagedLoginVersion **1 (classic)**, CloudFront `d5ta0i18h9thf.cloudfront.net`, **ACTIVE**. Prefix domain `globevoy-prod-083409` still **ACTIVE** |
| A4 Route 53 | CREATE A + AAAA alias `auth.globevoy.com` → `d5ta0i18h9thf.cloudfront.net` (Z2FDTNDATAQYW2). Zone now 15 records (12 before + 3 new). Zoho/SES/www/apex untouched |
| A6 Hosted UI | `https://auth.globevoy.com/login?...` → 200; TLS subject CN=auth.globevoy.com (Amazon RSA 2048); classic GlobeVoy branding shown; prefix domain still 200. OIDC discovery: issuer unchanged, `authorization_endpoint` now `https://auth.globevoy.com/oauth2/authorize` |
| CI | `feature/gv-auth-001` @ 534df32: Validate current Globevoy baseline **success** |
| Merge | `main` 10d77ce → **534df32** (fast-forward) |
| Website | `production-auth-001.zip` (508 files, SHA-256 `e1b5aa44…6be5`); scanner PASS; ancestry PASS (contains live 10d77ce); no prefix-domain reference in the package. **Amplify job 278 SUCCEED**; live manifest 534df32; 8/8 sampled files match |
| Live redirect | globevoy.com "Continue to sign in" → `auth.globevoy.com/login`, `response_type=code`, `code_challenge_method=S256`, challenge + state present, `redirect_uri=https://globevoy.com/auth-callback.html`, scopes unchanged |
| Unchanged | Lambda `$LATEST` = version 37 code (`luP99+zh…`), `GV_ANALYTICS_STORE_EMAIL=on`, containment settings absent; GA4 loader unchanged |

Owner account tests (section 5): **passed**, reported by the owner 2026-12-02. Covered existing sign-in, sign-up with email code, password recovery, logout, My Trips/session and `www`.
