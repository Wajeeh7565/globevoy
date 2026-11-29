# GlobeVoy recommendation engine: consolidated report and release (Nov 29, 2026)

Production stays on Lambda **version 26** until approved. Nothing in this report was deployed; no Lambda setting, collector schedule or paid provider request was changed or made, except the approved Toronto/Vancouver collector pilot (free Travelpayouts endpoint).

## How the numbers were measured (read first)
- **Data: real.** A read-only recording (`ops/fare-map/record-snapshot.mjs`) of everything the search reads, taken 2026-11-29 06:46 UTC after the collector pilot: 2,528 fare partitions (214,544 fares), 20,855 daily-date rows asked (7,362 with dates), the 467-city Price Index and 105 cities of verified hotel prices. 10 departure cities (Toronto, Vancouver, New York, Los Angeles, Mexico City, London, Paris, Dubai, Singapore, Sydney) x 8 budgets (C$1,500-15,000) x 1 and 2 travellers. About 2,800 DynamoDB read calls, ~14,400 read units (under US$0.01).
- **Verification: simulated.** The real search, live-check and hotel-selection code runs offline; the Ignav and Nuitee replies are mocked from the recorded fares and the measured hotel levels. "Live Best Use" below means the simulated live page, not real provider prices. No paid request was made.
- **Hotel truth.** Two assumptions, because the replay cannot know which is right: *booked* (the verified price of rooms Nuitee actually booked, used where a city has it) and *price index* (the median well-reviewed 3-4 star hotel). The evidence (83 cities, below) favours *booked*; tables use it unless marked.
- **Harness fixes this round** (both made earlier page-level numbers too optimistic or too pessimistic): the live page now receives the Price Index (before: never offline), and the hotel mock confirms the hotel market (before: every trip with an expansion city failed). All numbers below use the corrected harness, baseline and candidate alike.

## Problems found and their root causes
| Problem | Root cause (evidence) |
|---|---|
| Guest at Toronto C$7,500 got 39% of the budget (live, Nov 29) | **4-city trips always fail the live flight check** (adapter limit 4 legs; a 4-city trip has 5). Production builds them from about C$6,800 and often ranks one first; a guest is checked one trip at a time, so the first check fails and the guest falls to a cheaper trip. In the replay every 4-city check failed with `too-many-flight-legs`. |
| C$2,000 from North America: no trip | The cheapest 2-city trips were US$18-101 over the spendable budget (Toronto Krakow > Yerevan +101, Vancouver Warsaw > Kutaisi +18, Los Angeles +21, New York +22). Not flights or stay length: hotels planned above what gets booked, and return flights without daily dates carry a 30-50% buffer. At C$1,500 the gap is US$160-350: a single city is the honest answer there. |
| Hotels planned too high | On 83 cities with verified Nuitee prices, the plan (Price Index x1.05) was a **median 39% above the verified live price** (73% of cities over by 15%+). The index is the median well-reviewed 3-4 star hotel; the live step books the cheapest well-rated (7.0+) room. Live analytics agree: shown trips verified at a median +15% over the model estimate, far below the index plan. Quality is fine: all 111 shown stays rated 7+ (median 8.8). |
| Few daily dates for flights home (19 of 392) | **Collector route selection**: the date pass fetches each origin's 30 cheapest routes only. Prague > Toronto is collected only if Toronto is among Prague's cheapest or vice versa. Real data: 66% of flights between cities have daily dates, 15% of flights home (Toronto 8%). Not expiry (rows 0-1 day old), keys, code mapping or the search's reads. |
| Same trips for everyone (analytics: 494 candidates, 29 routes shown) | Verified from `results.csv` (47 usable searches, not 49; other figures confirmed): **only 158 of 494 candidates (32%) were ever live-checked** (3.4 per search); the page checks the pool top-down and stops. The pool is deterministic, so identical searches show the same page (12 Toronto C$2,000-3,000 searches on one version: 4 distinct pages). All 18 C$1,500-2,000 recommendations came from versions before strict multi-city (Halifax, Moncton, Ottawa, Mexico City). |
| 70% of trips leave in December/January | **The fare data itself**: Toronto has 405 fares for December, 84 for April, 57 for May (all origins: December ~4x April). Built trips are already 64% Dec/Jan and the ranking passes it through. |
| Domestic backup after a failed check | Version 26's backup rule moves the *safest* trip forward after a failure, often a short trip at home (replay: Toronto C$1,500 guest got Halifax after Warsaw failed its date guard). |
| Hostel for a couple at C$7,500-15,000 (analytics) | Both from version main-c1e5b68 (Nov 28 03:09), before `NUITEE_HOTEL_CLASS=on`. Already fixed in production. |
| Live checks rejected 15% for date/business guard | Mostly sensible rules: too much time in transit (17) or too few nights after a long journey (e.g. Denpasar 4 nights, 8). |

## What the release changes (all switches; off = version 26)
| Switch | What it does |
|---|---|
| `FARE_MAP_FOUR_CITY_LIVE=on` (existing) | 4-city loop trips are live-checked with 5 legs instead of failing before any request. Only budgets that build 4-city trips (about C$6,800+) pay for it. |
| `FARE_MAP_SINGLE_CITY_FALLBACK=on` (new) | Up to about C$2,000, when the search built no multi-city trip at all, one trip entirely abroad instead of an empty page; the page shows "A two-city trip from X starts at about C$Y" with a one-click search. Above C$2,000 strict multi-city stands. Multi-city exploration is unchanged (it applies only after it found none). |
| `FARE_MAP_HOTEL_PLAN=adaptive` (new) | Each city's hotel plan moves from its Price Index level toward its own verified live price in proportion to the evidence (weight checks / (checks + 3), at most 5 checks). Cities without verified prices keep the index level: no global discount. |
| `FARE_MAP_VISITOR_VARIETY=on` (existing) | Pool picks choose at random among trips within 0.03 of the best diversity-adjusted score, per visitor; the probability is logged for later learning. |
| `FARE_MAP_ABROAD_BACKUPS=on` (new) | From about C$1,500, after a failed check a trip that touches the home country is never checked before a trip abroad still in the queue. |

Rejected after measurement (removed or left off): guest re-ranking by score (worse when the first check fails, and it cancelled variety), month spread in the pool (no effect: the skew is in the data), dropping unverifiable trips (hurt C$15,000), a global "booked" hotel discount (regressions; replaced by adaptive), daily dates between cities on the search (no extra trips: the misses are flights home), domestic-last ordering (no further effect), two discovered cities per trip (no effect), beam targeting and luxury tiers at C$10,000-15,000 (plan up, live down).

## Real-data results: version 26 -> release
Hotel truth *booked*, 1 traveller, 10 departure cities. Best Use = share of the entered budget (target 85-90%).

| C$ | found a trip | multi-city | multi-country | Best Use plan | live Best Use signed in | live Best Use guest | Lowest Cost | Lowest Cost abroad |
|---|---|---|---|---|---|---|---|---|
| 1,500 | 100 -> 100 | 35 -> 45 | 35 -> 45 | 72 -> 77 | 83 -> 83 | 82 -> 83 | 60 -> 62 | 100 |
| 2,000 | **80 -> 100** | 100 -> 79 * | 100 -> 79 * | 70 -> 77 | 81 -> 80 | 81 -> 80 | 58 -> 65 | 100 |
| 3,000 | 100 | 100 | 100 | 72 -> 72 | 85 -> 83 | 85 -> 81 | 45 -> 45 | 100 |
| 4,000 | 100 | 100 | 100 | 75 -> 79 | 86 -> 86 | 83 -> 85 | 45 -> 49 | 100 |
| 5,000 | 100 | 100 | 98 -> 98 | 68 -> 73 | 79 -> 82 | **70 -> 83** | 41 -> 43 | 90 |
| 7,500 | 100 | 100 | 100 | 68 -> 76 | 83 -> 86 | **67 -> 81** | 43 -> 42 | 100 |
| 10,000 | 100 | 100 | 100 | 67 -> 69 | **62 -> 82** | **62 -> 82** | 40 -> 40 | 100 |
| 15,000 | 100 | 100 | 100 | 55 -> 59 | 51 -> 57 | **39 -> 59** | 19 -> 19 | 100 |

\* The C$2,000 searches that had no trip now show an international single city with the 2-city hint (2 of 10 searches); every multi-city trip found before is still shown.

Under the *price-index* hotel truth the release is better everywhere as well (in the 85-90% band at C$1,500 70 -> 100%, C$2,000 38 -> 75%, C$10,000 30 -> 60%; live Best Use C$15,000 54 -> 76%).

**2 travellers** (booked truth): found a trip C$2,000 40 -> 100%, C$3,000 90 -> 100%, C$4,000 90 -> 100%; live Best Use C$7,500 81 -> 86%, C$15,000 57 -> 69% (guest 46 -> 65%); domestic trips on live pages 7 -> 5 (Vancouver C$1,500, where nothing abroad fits US$1,100 for two). Trade-off: same-country trips at C$3,000 3 -> 11% (multi-country 97 -> 89%).

**When the first trip fails its live flight check** (as on Nov 29, booked truth): guest C$5,000 66 -> 83%, C$7,500 67 -> 81%, C$10,000 62 -> 73%; C$2,000 80 -> 75% and C$4,000 84 -> 84%.

**Guest vs signed-in**: with the release the guest's trip equals the signed-in Best Use at C$1,500, 4,000, 5,000, 10,000 and 15,000 within 3 points; the remaining gaps are C$3,000 (guest 81 vs 83) and C$7,500 (81 vs 86). Before: up to 23 points (C$10,000 62 vs 62 but C$7,500 67 vs 83, C$15,000 39 vs 51).

**Hotels**: no hostels or dorms (class filter), well-rated rooms (live analytics: 111 stays, all 7.0+, median 8.8); Best Use top-up buys better-rated hotels only after the live check, never for Lowest Cost.

### Diversity and dates
- Visitors: distinct guest trips per 3 visitors with the same search 1.4-2.0 (version 26: 1.0, always the same trip); distinct signed-in pages 1.4-2.0 (1.0).
- Distinct routes shown over the benchmark: 262 -> 260 of 537-554 trips (variety works across visitors, not within one run).
- Departure months shown: December 18 -> 20%, January 47 -> 48%, February 20 -> 19%, March 11 -> 10%, April-May 3 -> 4%. **Unchanged**: the concentration comes from the fare data (December ~4x more fares than April); only more collection for months 3-6 changes it.
- No-result rate (1 traveller): 2.5% -> 0% of searches.

### Search time and provider requests (simulated, per search)
| | version 26 | release |
|---|---|---|
| Search time (offline, 30 ms simulated reads) median / max | 0.72 s / 1.0 s | 0.72 s / 1.0 s |
| Ignav requests (paid) | 15.1 | 18.5 (+22%) |
| Nuitee requests | 9.1 | 11.0 (+20%) |

The increase is the 5-leg checks at C$6,800+ (4-city trips that now get verified) and the C$2,000 fallback trips that used to be no result. Per-search caps are unchanged (8 checks, 15-minute fare cache). Lower budgets pay nothing extra.

## Recommendation examples (simulated live page, booked hotel truth, release)
| C$ | Toronto guest | Vancouver guest | London guest |
|---|---|---|---|
| 1,500 | Mexico City 7n (84%) | Tirana 6n (85%) | Ankara 4n > Belgrade 5n (82%) |
| 2,000 | Mexico City 5n > Guatemala City 6n (85%) | Nashville 4n (73%, single-city fallback; v26: no trip) | Ankara 4n > Belgrade 5n (76%) |
| 3,000 | Yerevan 4n > Warsaw 6n (76%); signed in Best Use Cairo 4n > Budapest 7n (84%) | Bangkok 5n > Ho Chi Minh City 7n (87%) | Prague 7n > Larnaca 7n (73%; v26: Paphos > Frankfurt 60%) |
| 5,000 | Amsterdam 7n > Malta 5n > Warsaw 7n (79%) | Yerevan 8n > Ljubljana 7n > Sharjah 4n (87%; v26: Paris > Istanbul 79%) | Paphos 5n > Rome 5n > Rotterdam 6n (56%) |
| 7,500 | Hurghada 4n > Cairo 6n > Izmir 4n > Paris 8n (74%; v26: Yerevan > Copenhagen 43%) | Barcelona 4n > Dusseldorf 3n > Zurich 7n > Bucharest 5n (87%; v26: 67%) | Las Palmas 4n > Lanzarote 5n > Dublin 7n (79%) |
| 10,000 | Paris 9n > Malta 9n > London 8n (82%) | Paris 4n > Zurich 4n > Athens 10n > Rome 8n (82%; v26: Fergana > Bangkok 59%) | Las Palmas 4n > Lanzarote 5n > Dublin 7n (59%) |
| 15,000 | Hurghada 4n > Cairo 10n > Budapest 6n > Paris 6n (46%; v26: Sharjah > Warsaw 26%) | Paris 4n > Zurich 4n > Athens 10n > Rome 8n (55%; v26: 39%) | Paphos 5n > Rome 5n > Rotterdam 6n (21%) |

Signed-in pages add a Lowest Cost (e.g. Toronto C$5,000 Yerevan 4n > Warsaw 7n, 40%) and Something different (Toronto C$5,000 Berlin 4n > Salzburg 4n > Riga 6n).

## Collector pilot (Toronto, Vancouver)
- Run from a clean `main` checkout on this computer; the EC2 collector, its schedule, automatic shutdown and worldwide pass were not touched. 1,600 free Travelpayouts requests in ~10.5 minutes; 400 route-months written (~400 write units, about US$0.001).
- Flights home with daily dates among those the search asks for: **Toronto 8% -> 17%, Vancouver 6% -> 11%**; other cities unchanged (not in the pilot).
- Limit: ~60% of home routes have no daily prices at Travelpayouts at all (spot check of a second free endpoint, v3 grouped_prices: 4 of 40 routes). The collector cannot fill those; the search keeps estimated return dates, which the live check verifies.
- Code (tested, not enabled): `run-date-pass.cjs --home-origins <codes>` and `--record-empty` (empty markers; the pilot's resumed chunks re-asked ~1,200 empty routes without it).
- **Scaling (needs approval):** add to the date pass ExecStart in `ops/fare-map/ec2/globevoy-fare-map.service`: `--home-origins YTO,YVR,YMQ,NYC,LAX,LON,PAR,... --home-routes 200 --record-empty`, choosing home cities by search volume (analytics). Estimate: ~2,400 requests per home city per pass (~10 minutes each at 250/minute), inside the existing 15-hour pass limit for about 50 home cities. Rollback: restore the unit file (`.bak`) or drop the flags.

## Alternative flight pricing structures (findings, nothing built)
- Cached fares (Travelpayouts, free): the collector uses only GraphQL `prices_one_way`, so every leg is a separately priced one-way. Travelpayouts also serves cached round-trip prices; usable for "round trip home <-> first city + regional one-ways" only where the trip returns from its first city, which strict multi-city loops rarely do.
- Live check (Ignav, paid): the adapter sends one-way requests only; whether Ignav supports return or multi-city requests is not documented in the repo. Would need a paid test (approval).
- Duffel: offers are built from slices, the API's form for open-jaw and multi-city itineraries; only the sandbox is wired here and the public live pilot is off. Open-jaw and multi-city fares are therefore feasible in principle through Duffel, as a new paid live integration (approval).

## Remaining limitations
- **High budgets**: C$15,000 live Best Use 57% (guest 59%), London C$15,000 21%. From cheap-flight origins the search builds no trip that can spend the budget (London C$15,000: the most expensive complete trip uses 47%); beam targeting and luxury tiers did not help live. Needs candidate generation for long-haul multi-region trips and comfort data (cabin class is not in the fare data).
- **C$1,500 from North America**: 2-city trips do not fit (US$160-350 over); single cities abroad are shown (allowed).
- **Dates**: Dec/Jan concentration follows the fare data.
- **Same-country pairs for 2 travellers at C$3,000** (11%); Vancouver C$3,000 "Something different" Ottawa > Edmonton.
- **Single-city fallback quality**: Vancouver C$2,000 shows Nashville (abroad, but close to home).
- **Guests at C$3,000 and C$7,500** are 2-5 points below signed-in.
- **Verification is simulated**: live provider behaviour (prices, availability) can differ; the release must be confirmed with a few live searches.

## Production release (awaiting approval)
1. Release source: `main` (this merge). Package: `node ops/release/package-backend.cjs --output gv-recs-<commit> --enable-production-accounts` from a clean `main` checkout (refuses a dirty tree); expected handler `src/lambda.handler`.
2. Rollback point first: `aws lambda get-function-configuration --function-name globevoy-recommendations > ~/rollback/config-<time>.json`, then `aws lambda publish-version --function-name globevoy-recommendations --description "pre-<commit> (rollback)"` (captures version 26 code and settings).
3. Deploy the code with every new switch off: `aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://.cache/gv-recs-<commit>.zip`, wait, `publish-version --description main-<commit>`. Behaviour is identical to version 26.
4. Add the five settings (keep all existing ones): `FARE_MAP_FOUR_CITY_LIVE=on`, `FARE_MAP_SINGLE_CITY_FALLBACK=on`, `FARE_MAP_HOTEL_PLAN=adaptive`, `FARE_MAP_VISITOR_VARIETY=on`, `FARE_MAP_ABROAD_BACKUPS=on`; publish a version.
5. Frontend (Amplify, separate release): `frontend/scripts/results.js` and `trip-search.js` show the 2-city hint under a fallback trip. Without it the fallback trip is still shown, only without the hint line.
6. Live checks (about 4 searches, paid): Toronto C$7,500 guest and signed in, Vancouver C$2,000, London C$10,000. Keep if Best Use and trip quality are at least as good as version 26.
7. **Rollback**: remove the five settings (immediate, no code change), or restore the rollback version's code (`update-function-code` from that version) and the saved configuration.

## Deployed (Nov 29, 2026, approved by Wajeeh)
- Rollback point: Lambda **version 26** (main 56fe393 + top-up, guest order, 2-city hint; 32 settings). Full configuration saved in ~/rollback (globevoy-recommendations-config-20261129T123615Z.json).
- Code: main 804de5b, package SHA256 (base64) 5kNIhdHgZIWmkVMtQ/vrQuX5q8x69qiBPSNyeuGCWHk=, **version 27** (new switches off; smoke test 200).
- Settings added: FARE_MAP_FOUR_CITY_LIVE=on, FARE_MAP_SINGLE_CITY_FALLBACK=on, FARE_MAP_HOTEL_PLAN=adaptive, FARE_MAP_VISITOR_VARIETY=on, FARE_MAP_ABROAD_BACKUPS=on -> **version 28** (37 settings). Frontend hint line not yet released (Amplify).
- Live checks (4 real searches, no errors in the logs):

| Search | version 26 (Nov 29) | version 28 |
|---|---|---|
| Toronto C$7,500 guest | Yerevan 4n > Copenhagen 9n, 39% | Baku 6n > Almaty 8n, 75% |
| Toronto C$7,500 signed in | Best Use 85%, 3 trips | Best Use Hurghada 4n > Cairo 5n > Izmir 4n > Paris 7n, 84%; Lowest Cost Venice > Baku 58%; 2 trips (3 date/business guard failures, 2 missing live hotel rates, then the 25 s live-check limit) |
| Vancouver C$2,000 | no trip | Mexico City 7n, 67% (single-city fallback); Lowest Cost Nashville 4n 63% |
| London C$10,000 | Lanzarote > Eindhoven, 50% | Tbilisi 3n > Samarkand 6n > Stockholm 7n, 42%; Lowest Cost Madinah > Amsterdam 30%; Something different Baku > Budapest 37% |

- Watch: London C$10,000 (one sample, 8 points lower) and the signed-in page reaching 3 trips at C$7,500 (page 28-31 s).
- Roll back: remove the five settings (`aws lambda update-function-configuration` with the saved configuration; immediate, code unchanged), or restore version 26's code with `update-function-code` and the saved configuration.
- Website (Amplify, uploaded by Wajeeh, Nov 29): package production-0e42a9a (ZIP SHA-256 00c8ac9bc0f691c3d3b81cfec0b33fefd27641aef6eef04ad4ffd8c9882604ff), built from main 0e42a9a with React and accounts; ancestry check PASS against live e302407. After upload: `release-manifest.json` commit 0e42a9a, all 507 served files match their SHA-256; home, sign-in, itinerary and booking pages load without console errors; the results page was not loaded with a search (that is a paid live search). Rollback: upload the previous zip in Amplify.
- Known: `account-lifecycle-browser` test fails 1 of 4 (form keeps no origin after the sign-in round trip) on this release and 3 of 4 on the live commit e302407, so it predates the release. `ops/release/verify-live-ancestry.mjs` does nothing when run directly on Windows (its "run as script" check never matches a Windows path); run its `checkAncestry` until fixed.
