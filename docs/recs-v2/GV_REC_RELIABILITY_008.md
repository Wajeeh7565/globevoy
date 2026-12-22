# GV-REC-RELIABILITY-008: real prices, production website against 007

22 December 2026. 75 searches with real Ignav and Nuitée prices, approved by the owner: 25 scenarios on the production
website (V55, commit d5e2355), the same 25 with the V55 rules in isolated staging, and the same 25 with 007 in isolated staging.
Month searches (February or March 2027), CAD, from YYZ, YVR, YUL and YYC. No bookings. Production code and settings unchanged.

| 25 searches each | Production website | V55 in staging | 007 in staging |
|---|---|---|---|
| Searches with no trip | 1 | 4 | 2 |
| Trips shown | 61 | 45 | 53 |
| Searches with a multi-city trip | 6 | 4 | 11 |
| Searches with a multi-country trip | 5 | 4 | 5 |
| Different countries | 15 | 15 | 11 |
| Trip checks passed | 61 of 103 | 46 of 95 | 55 of 89 |
| Failed on price / time / overnight flight / other | 32 / 2 / 8 / 0 | 33 / 11 / 4 / 1 | 27 / 7 / 0 / 0 |
| Explore More clicks that worked | 5 of 13 | 5 of 15 | 5 of 16 |
| Median search time | 12.4 s | 16.3 s | 15.7 s |

Supplier use: 1,054 requests (723 Ignav, about US$1.45; 331 Nuitée, free). Limit 1,235.

## What this does and does not show

- 007 shows more multi-city trips than production (11 searches against 6). 25 searches is a small sample.
- 007 has **not** been shown to be better overall: production showed more trips and had fewer empty searches.
- The staging runs are not a fair stand-in for production. They used the 38 trip-builder settings from the 005 work and left out
  57 production settings. In a dry run with made-up prices, adding them changed 9 of 25 V55 searches and 10 of 25 for 007. The
  `ENABLE_*` group causes it; the planner V2 and city registry settings alone changed nothing. The simulations in 005, 006 and 007 used
  the same 38 settings, so their results compare versions with each other, not with production.
- Staging also ran two searches at a time without production's shared price cache, which explains part of its time failures.
- Open: at C$1,000 from Toronto production showed two trips where every local or staging run rejected them as over budget, although the
  recorded fares gave the same plans as the live table. The cause is not known.

## Causes of failed trip checks

1. **Price (92 of 287 checks).** Live flights were 1.41 times the plan for multi-city trips and 1.18 times for one city (median).
2. **Time (20).** Nuitée took about 7 s (median) and up to 12 s; replies after 12 s are dropped. `NUITEE_RATE_DEADLINE` exists for
   this, is off, and has not been measured live.
3. **Overnight flights (12, and 6 Explore clicks).** The plan counts nights from the departure day; the live flight lands a day later
   and the first stay becomes too short. None with 007 (`FARE_MAP_ARRIVAL_AWARE`).
4. **One** check had a flight with no live price.

## Changes

- A pool search with no route now answers in pool mode. Before, the website took it for an older API and sent two more searches. In 38
  no-route cases the follow-up requests never checked a trip. No supplier requests were wasted; the customer waited about twice as long.
- The verification record said Toronto, CA, CAD for every search. It now records the airport code, or `other`.
- `ops/live/paired-staging/`: the engine, handler and runner for this test. Build the package with every non-secret production setting.

Rollback: revert this commit. Neither change alters which trips are planned, checked or shown.
