# Trip bank: the two 25-pair live tests, in full

24 December 2026. Branch `claude/trip-bank-codex-review`. Live supplier prices, isolated staging. **Neither test met the rule. Do not turn the bank on.**

- **Test 2** (the "retest"): V55 against V55 with the trip bank.
- **Test 3**: V55 against V55 with the trip bank **and** the six-second hotel limit, on 25 other searches.
- Test 1 (21 pairs, 23 December, stopped by the hotel supplier) is in [GV_REC_BREAKTHROUGH_010.md](GV_REC_BREAKTHROUGH_010.md) and unchanged.

Data, one row each: [searches.csv](trip-bank-live-tests/searches.csv) (100 searches) and [checks.csv](trip-bank-live-tests/checks.csv) (338 trip checks).
They hold our own routes, counts, reasons and times. Prices, hotel names and supplier replies are left out because this repository is public.

## 1. The rule, fixed before each test and not changed

Written in `ops/trip-bank/README.md` before any result:

1. **Go on** if the bank shows at least 20% more trips **and** twice the multi-country trips, **with no more empty pages**.
2. **Stop and explain** if fewer than 75% of the banked trips checked pass.

| Rule | Test 2 | Met | Test 3 | Met |
|---|---|---|---|---|
| Trips +20% | 58 to 68 (+17%; 70 needed) | **No** | 62 to 70 (+13%; 75 needed) | **No** |
| Multi-country twice | 27 to 48 (1.8; 54 needed) | **No** | 27 to 43 (1.6; 54 needed) | **No** |
| No more empty pages | 0 and 0 | Yes | 0 and 0 | Yes |
| 75% of banked trips pass | 58 of 64 (91%) | Yes | 53 of 61 (87%) | Yes |

## 2. Results, each test and together

V55 first, the bank version second. The rule was set for each test alone, so the last column decides nothing.

| | Test 2 | Test 3 | Both (50 pairs) |
|---|---|---|---|
| Trips shown | 58, 68 | 62, 70 | 120, 138 (+15%) |
| Multi-country trips | 27, 48 | 27, 43 | 54, 91 (1.7 times) |
| Multi-city trips | 27, 59 | 30, 58 | 57, 117 |
| Pages with three trips | 12, 18 | 13, 20 | 25, 38 |
| Empty pages | 0, 0 | 0, 0 | 0, 0 |
| Different trips shown | 26, 34 | 21, 31 | 35, 42 |
| Cities | 33, 40 | 30, 38 | 43, 43 |
| Countries | 20, 25 | 21, 23 | 26, 26 |
| Trip checks passed | 58 of 89, 68 of 75 | 62 of 93, 70 of 81 | 120 of 182, 138 of 156 |
| Median search, seconds | 15.3, 11.9 | 14.1, 8.9 | 14.9, 11.4 |
| Explore clicks priced live within budget | 5, 17 of 25 | 11, 18 of 25 | 16, 35 of 50 |
| Explore ideas per page | 19.4, 25.2 | 19.6, 24.3 | 19.5, 24.7 |
| Pages with more / same / fewer trips | 10 / 12 / 3 | 8 / 16 / 1 | 18 / 28 / 4 |
| Pages with more / same / fewer multi-country | 15 / 8 / 2 | 15 / 6 / 4 | 30 / 14 / 6 |

Every trip shown, in all 100 searches, had live flight and live hotel prices. Over the 50 pairs both versions showed 43 cities in 26 countries: the
bank adds variety on a page, not a wider map.

## 3. By traveller and budget (V55, bank)

| | Pages | Trips | Multi-country | Full pages | Banked trips passed | Explore priced |
|---|---|---|---|---|---|---|
| Test 2, one adult | 20 | 48, 55 | 24, 43 | 11, 15 | 51 of 56 | 3, 14 |
| Test 2, two adults | 5 | 10, 13 | 3, 5 | 1, 3 | 7 of 8 | 2, 3 |
| Test 3, one adult | 20 | 48, 56 | 21, 41 | 9, 16 | 48 of 56 | 9, 13 |
| Test 3, two adults | 5 | 14, 14 | **6, 2** | 4, 4 | 5 of 5 | 2, 5 |
| **Both, one adult** | 40 | 96, 111 | 45, 84 | 20, 31 | 99 of 112 | 12, 27 |
| **Both, two adults** | 10 | 24, 27 | **9, 7** | 5, 7 | 12 of 13 | 4, 8 |

| Budget, both tests | Pages | Trips | Multi-country | Banked trips passed |
|---|---|---|---|---|
| Under C$2,500 | 13 | 27, 33 | 3, 7 | 15 of 22 |
| C$2,500 to 3,499 | 19 | 49, 52 | 18, 39 | 46 of 52 |
| C$3,500 to 4,499 | 10 | 23, 29 | 14, 27 | 29 of 30 |
| C$4,500 and more | 8 | 21, 24 | 19, 18 | 21 of 21 |

**Couples.** The number of trips did not fall (24 to 27 over both tests, 14 to 14 in test 3). The number of **multi-country** trips did: 6 to 2 in
test 3, 9 to 7 together (3 to 5 in test 2). The fall comes from pairs 123 and 125, both couples in February with more than C$5,000, where V55 showed three
multi-country trips and the bank version one. Ten pages are too few for a firm number.

## 4. Weaknesses found

**A. Banked one-country trips push out V55's multi-country trips.** Banked trips go first, whatever they are:

- `opportunity-candidate-source.js` sorts all banked trips above all others; "more than one country first" applies only among banked trips.
- `generated-tour.js` (`checkedBefore`) then fills the first round with banked trips, so V55's own are checked only if places are left.

Counted two ways, 50 pairs:

| Count | Test 2 | Test 3 | Both |
|---|---|---|---|
| One-country banked trips shown, all pages | 11 | 14 | 25 |
| ... on pages where V55 showed a multi-country trip | 6 | 11 | 17 |
| ... and one of those V55 trips is missing from the bank's page (one for one) | 5 | 8 | **13** |

The 13 are on 11 pages: pairs 7, 10, 12, 14, 24, 109, 111, 117, 121, 123, 125. **13 is the better count; 17 was reported first.** Typical banked trips:
Fort Lauderdale > Boston and Cabo San Lucas > Mexico City. Typical V55 trips lost: San Jose > Medellin and San Jose > New York. Those V55 trips had
passed the same live check at the same moment in the V55 search. "Stronger" here means more than one country, the owner's first priority; it was not
judged by travellers. On pairs 7 and 111 a failed check also left the page one trip short.

**B. The bank holds little for couples.** Trips that fit two adults, by month and budget level: 0 to 4, against 2 to 15 for one adult; none at C$2,000. For
February at C$5,000 it held three, two of them multi-country, yet pairs 24, 123 and 125 each showed two one-country banked trips and no banked
multi-country one. Why those two did not reach the page is **not known**. A and B meet here: couples see the same two one-country trips.

**C. Low budgets.** Under C$2,500 the bank showed 7 multi-country trips on 13 pages, and 15 of 22 banked trips passed, against 96 of 103 above that.

**D. Failed first trips are not always replaced.** 12 bank pages stayed at two trips (7 in test 2, 5 in test 3).

A, and the couples in B, were looked for after the results were known. They are leads to test, not proof.

## 5. The six-second hotel limit

`NUITEE_SEARCH_SECONDS=6`, in `nuitee-hotel-708c.js` (`citySearchSeconds`, used by `searchBody`). Unset everywhere, off by default.

- It changes one field, `timeout`, in the request for a city's hotels: how long the **supplier** may search. Whole numbers 4 to 10; anything else means 10,
  as before. It covers featured trips and Explore. The check of one already chosen hotel keeps 10.
- It does **not** change GlobeVoy's own cut-off (12 seconds per hotel request), the hotel rules, the price rules or the number of requests allowed.
- Test: `tests/backend/rec-reliability-008.test.cjs`. Undo: unset it.

| Hotel replies | Test 2, V55 (10 s) | Test 2, bank (10 s) | Test 3, V55 (10 s) | Test 3, bank (6 s) |
|---|---|---|---|---|
| Requests | 134 | 184 | 154 | 191 |
| Median, seconds | 6.1 | 3.9 | 3.8 | 3.3 |
| Slowest tenth from, seconds | 9.7 | 9.9 | 9.6 | 6.4 |
| Slowest, seconds | 11.0 | 10.5 | 12.0 | 10.9 |
| No reply | 1 | 0 | 4 | 2 |
| "No rooms" (code 2001) | 2 | 0 | 0 | 4 |

**Limitations**

- **Not tested alone with the bank.** In test 3 the bank and the limit changed together, so neither can be credited with the result.
- **It is a request, not a guarantee.** Replies still took up to 10.9 seconds.
- **It may cost some hotels.** Test 3 had four "no rooms" replies with six seconds and none on V55; two of the four left a page one trip short (pairs 108
  and 112). Test 2 had two with ten seconds. Too few to call. The earlier 30-pair hotel test found the same number of usable hotels and could not rule out
  a small price difference ([008](GV_REC_RELIABILITY_008.md)).
- Two pages still ran out of time for a last check (pairs 101 and 111).

## 6. Supplier use and money

**Authorization.** The owner set the limit on 22 December 2026 (03:37 UTC), before the first live test: "Maintain a maximum incremental spending limit of
US$10 across all live testing." Every run below also had its own approval from the owner. No bookings, payments or production changes were allowed or made.

Flight requests (Ignav) at the public price, US$2 per 1,000 ([price list](https://ignav.com/pricing)). Hotel requests (Nuitée) counted as free.

| Run | Approved (UTC) | Flight | Hotel | US$ |
|---|---|---|---|---|
| 1. 50 staging searches | 22 Dec 05:28 | 496 | 239 | 0.992 |
| 2. 25 searches on the production website | 22 Dec 05:42 | 227 | 92 | 0.454 |
| 3. 25 corrected staging searches | 22 Dec 08:48 | 232 | 108 | 0.464 |
| 4. Hotel wait test | 22 Dec 11:30 | 0 | 60 | 0.000 |
| 5. 50 searches, three settings (009) | 23 Dec 01:51 | 494 | 196 | 0.988 |
| 6. First bank | 23 Dec 03:58 | 347 | 413 | 0.694 |
| 6. Test 1, 21 pairs | same | 475 | 265 | 0.950 |
| 7. Second bank | 23 Dec 20:58 | 400 | 241 | 0.800 |
| 7. **Test 2**, 25 pairs | same | 603 | 318 | 1.206 |
| 8. Test 3, first start (stopped) | 24 Dec 17:03 | 13 | 4 | 0.026 |
| 8. **Test 3**, 25 pairs | same | 620 | 345 | 1.240 |
| **Total** | | **3,907** | **2,281** | **7.814** |

- **US$7.81, not US$7.82.** The reported 7.82 added rounded parts (1.91 + 0.99 + 1.64 + 0.80 + 1.21 + 1.27). About US$2.19 of the limit is left. It is
  **not** permission to spend: every run needs a new approval.
- **Calculated, not billed.** No invoice was checked. One flight request got no reply and is counted.
- **Hotel requests as free** follows the supplier's price page. Written confirmation is still missing.
- **Not included:** small AWS costs, not measured, and anything spent before 22 December.

| Requests per search | V55 flight, hotel | Bank flight, hotel |
|---|---|---|
| Test 2 | 12.5, 5.4 | 11.6, 7.4 |
| Test 3 | 12.9, 6.2 | 11.9, 7.6 |

These include the Explore click (at most 8). The bank version uses about a third more hotel requests, which matters for the supplier's per-minute
limit, and building a bank costs US$0.80 on top. The supplier refused at about 54 hotel requests a minute in test 1; both tests here were held to about 40.

## 7. Limitations

- Toronto only, January to March 2027, one bank of 62 combinations, about 40 minutes of one day.
- 25 pairs is small. Searches share banked trips, so pages are not independent. No significance is claimed.
- **Test 2 reused the searches of test 1**, so it can favour the bank. Test 3 used new ones, and it did less well.
- Three tests of one idea: a pass on one of three would have needed care. None passed.
- **The +20% rule was close to impossible in test 3.** Three trips a page is the most, so 25 pages hold 75; V55 showed 62, and +20% is 75. A flaw in the
  rule, not a reason to count a pass. A new target needs the owner's decision before the next test.
- The bank was 19 to 20 hours old. Behaviour at 24 to 36 hours was not tested live.
- Staging was compared with staging. Real visitors, bookings and other cities were not measured.

## 8. Every search

† more than one country. (b) from the bank. "x2" is two adults. Explore click: `priced` = live flight and hotel price within budget; `budget` = too expensive;
`schedule` = flight times refused; `hotel` / `flight` = no live price.

### Test 2

| Pair | C$, adults | V55 | With the bank | Multi-country | Seconds | Explore click |
|---|---|---|---|---|---|---|
| 1 | 2,000 x1 | Boston; Halifax | Boston > Guadalajara † (b); Porto > Lisbon (b) | 0 → 1 | 16.3 → 12.1 | budget → budget |
| 2 | 2,000 x1 | Fort Lauderdale | Porto > Lisbon (b); Fort Lauderdale; Fort Lauderdale > Boston (b) | 0 → 0 | 16.6 → 11.8 | priced → budget |
| 3 | 2,000 x1 | Baltimore; Calgary; Boston | Baltimore; Calgary; Boston | 0 → 0 | 14.7 → 13.5 | schedule → schedule |
| 4 | 2,000 x2 | Fort Lauderdale; Regina | Fort Lauderdale; Regina | 0 → 0 | 14.5 → 14.4 | priced → priced |
| 5 | 2,200 x1 | Halifax | Boston > Guadalajara † (b); Porto > Faro (b) | 0 → 1 | 15.6 → 12.0 | budget → budget |
| 6 | 2,500 x1 | Marrakech > Lisbon †; Halifax | Belgrade > Lisbon † (b); Boston > Guadalajara † (b); Cartagena > Fort Lauderdale † (b) | 1 → 3 | 15.4 → 11.6 | budget → priced |
| 7 | 2,500 x1 | Dublin > Lisbon †; Guadalajara; San Jose > Medellin † | Cabo San Lucas > Mexico City (b); Casablanca > Malaga † (b) | 2 → 1 | 16.1 → 14.8 | budget → priced |
| 8 | 2,500 x1 | Cancun; Guadalajara; Baltimore | Budapest > Lisbon † (b); Thessaloniki > Vienna † (b) | 0 → 2 | 15.8 → 12.3 | schedule → schedule |
| 9 | 2,500 x2 | Fort Lauderdale; Halifax; Boston | Boston; Halifax | 0 → 0 | 14.9 → 11.7 | schedule → priced |
| 10 | 2,700 x1 | Dublin > Lisbon †; Guadalajara; San Jose > Medellin † | Budapest > Malaga † (b); Madrid > Porto † (b); Cabo San Lucas > Mexico City (b) | 2 → 2 | 6.9 → 11.7 | budget → priced |
| 11 | 3,000 x1 | Marrakech > Lisbon †; Halifax; Boston | Toulouse > Marrakech † (b); Boston > Guadalajara † (b); Cartagena > Lima † (b) | 1 → 3 | 2.9 → 11.9 | budget → priced |
| 12 | 3,000 x1 | Marseille > Porto †; Guadalajara; San Jose > Medellin † | Madrid > Porto † (b); Fort Lauderdale > Boston (b); Casablanca > Malaga † (b) | 2 → 2 | 14.4 → 8.5 | budget → priced |
| 13 | 3,000 x1 | Cancun | Budapest > Lisbon † (b); Thessaloniki > Vienna † (b); Vilnius > Barcelona † (b) | 0 → 3 | 14.5 → 2.6 | priced → schedule |
| 14 | 3,000 x1 | Marseille > Porto †; Guadalajara; San Jose > Medellin † | Warsaw > Malaga † (b); Madrid > Porto † (b); Cabo San Lucas > Mexico City (b) | 2 → 2 | 2.5 → 12.0 | budget → priced |
| 15 | 3,000 x2 | Halifax | Boston > Guadalajara † (b); Halifax; Fort Lauderdale > Boston (b) | 0 → 1 | 15.3 → 11.9 | priced → budget |
| 16 | 3,300 x1 | Vienna > Tbilisi †; Cancun; Copenhagen > Warsaw † | Podgorica > Copenhagen † (b); Budapest > Lisbon † (b); Vilnius > Barcelona † (b) | 2 → 3 | 14.8 → 11.7 | schedule → priced |
| 17 | 3,500 x1 | Marrakech > Lisbon †; Halifax; Dusseldorf > Milan † | Catania > Valencia † (b); Copenhagen > Berlin † (b); Cartagena > Lima † (b) | 2 → 3 | 16.7 → 12.5 | priced → priced |
| 18 | 4,000 x1 | Fort Lauderdale; San Jose > Medellin † | Istanbul > Gothenburg † (b); Warsaw > Malaga † (b); Madrid > Tirana † (b) | 1 → 3 | 15.4 → 12.5 | schedule → priced |
| 19 | 4,000 x1 | Paris > Copenhagen †; New York | Casablanca > Barcelona > Riga † (b); Budapest > Lisbon † (b) | 1 → 2 | 15.5 → 12.2 | schedule → priced |
| 20 | 4,000 x2 | Marrakech > Lisbon †; Mexico City | Mexico City > Boston † (b); Boston > Guadalajara † (b); Copenhagen > Berlin † (b) | 1 → 3 | 15.5 → 12.1 | budget → budget |
| 21 | 4,000 x1 | Marrakech > Lisbon †; Fort Lauderdale | Cancun > Boston † (b); Cartagena > Lima † (b); Toulouse > Marrakech † (b) | 1 → 3 | 13.1 → 10.5 | schedule → priced |
| 22 | 4,500 x1 | Copenhagen > Astana †; Sharjah > Rome † | Barcelona > Casablanca † (b); Budapest > Malaga † (b); Paris > Madrid † (b) | 2 → 3 | 25.0 → 3.2 | schedule → priced |
| 23 | 5,000 x1 | London > Krakow > Tbilisi †; Copenhagen > Venice > Vienna †; London | Casablanca > Barcelona > Riga † (b); Thessaloniki > Vienna † (b); Podgorica > Copenhagen † (b) | 2 → 3 | 24.1 → 3.2 | hotel → priced |
| 24 | 5,000 x2 | San Jose > New York †; San Jose > Medellin † | San Jose > Medellin †; Fort Lauderdale > Boston (b); Cabo San Lucas > Mexico City (b) | 2 → 1 | 14.9 → 15.3 | budget → priced |
| 25 | 5,000 x1 | Paris > Bologna > Stockholm †; Marrakech > Lisbon †; Cairo > Marrakech > Lisbon † | Cartagena > Fort Lauderdale † (b); Belgrade > Lisbon † (b); Algiers > Barcelona † (b) | 3 → 3 | 15.0 → 3.3 | schedule → priced |

### Test 3 (bank with the six-second hotel limit)

| Pair | C$, adults | V55 | With the bank | Multi-country | Seconds | Explore click |
|---|---|---|---|---|---|---|
| 101 | 2,100 x1 | Boston; Halifax | Boston > Guadalajara † (b); Porto > Lisbon (b) | 0 → 1 | 12.6 → 17.2 | budget → priced |
| 102 | 2,100 x1 | Cancun; Calgary; Baltimore | Cancun; Calgary; Baltimore | 0 → 0 | 14.1 → 11.0 | schedule → schedule |
| 103 | 2,200 x2 | Winnipeg; Fort Lauderdale | Winnipeg; Fort Lauderdale | 0 → 0 | 11.2 → 11.0 | priced → priced |
| 104 | 2,000 x2 | Guadalajara; Fort Lauderdale; Winnipeg | Guadalajara; Fort Lauderdale; Winnipeg | 0 → 0 | 2.4 → 2.2 | priced → priced |
| 105 | 2,300 x1 | Marrakech > Lisbon †; Halifax | Marrakech > Lisbon †; Porto > Lisbon (b); Boston > Guadalajara † (b) | 1 → 2 | 15.4 → 8.9 | budget → hotel |
| 106 | 2,600 x2 | Fort Lauderdale; Halifax; Boston | Fort Lauderdale > Boston (b); Halifax; Boston | 0 → 0 | 12.7 → 8.3 | budget → priced |
| 107 | 2,400 x1 | Marrakech > Lisbon †; Halifax | Marrakech > Lisbon †; Porto > Lisbon (b); Boston > Guadalajara † (b) | 1 → 2 | 13.5 → 2.5 | budget → budget |
| 108 | 2,400 x1 | Fort Lauderdale; Guadalajara | Porto > Lisbon (b); Guadalajara | 0 → 0 | 15.3 → 12.7 | priced → priced |
| 109 | 2,300 x1 | San Jose > Medellin †; Guadalajara | Porto > Lisbon (b); Guadalajara; Fort Lauderdale > Boston (b) | 1 → 0 | 11.2 → 8.0 | flight → budget |
| 110 | 2,600 x1 | Guadalajara > Cabo San Lucas; Winnipeg; Cancun | Thessaloniki > Vienna † (b); Guadalajara > Cabo San Lucas; Budapest > Lisbon † (b) | 0 → 2 | 13.5 → 13.8 | schedule → schedule |
| 111 | 3,100 x1 | Punta Cana > Fort Lauderdale †; Guadalajara; San Jose > Medellin † | Cabo San Lucas > Mexico City (b); Prague > Malaga † (b) | 2 → 1 | 15.3 → 16.9 | budget → priced |
| 112 | 2,800 x1 | Marrakech > Lisbon †; Halifax | Cartagena > Lima † (b); Boston > Guadalajara † (b) | 1 → 2 | 16.6 → 11.3 | priced → priced |
| 113 | 3,200 x1 | Marrakech > Lisbon †; Halifax | Toulouse > Marrakech † (b); Belgrade > Lisbon † (b); Catania > Valencia † (b) | 1 → 3 | 16.8 → 10.1 | budget → priced |
| 114 | 2,800 x1 | Cancun; Guadalajara > Cabo San Lucas | Budapest > Lisbon † (b); Thessaloniki > Vienna † (b); Vilnius > Barcelona † (b) | 0 → 3 | 16.9 → 2.2 | schedule → schedule |
| 115 | 3,100 x1 | Marrakech > Lisbon †; Halifax; Boston | Toulouse > Marrakech † (b); Belgrade > Lisbon † (b); Catania > Valencia † (b) | 1 → 3 | 5.7 → 5.3 | priced → priced |
| 116 | 3,400 x1 | Paris > Copenhagen †; Guadalajara > Cabo San Lucas; Cancun | Budapest > Lisbon † (b); Thessaloniki > Vienna † (b); Vilnius > Barcelona † (b) | 1 → 3 | 12.3 → 2.6 | priced → schedule |
| 117 | 3,600 x1 | San Jose > Medellin †; Guadalajara | Prague > Malaga † (b); Madrid > Porto † (b); Cabo San Lucas > Mexico City (b) | 1 → 2 | 16.6 → 8.5 | budget → priced |
| 118 | 4,200 x1 | Marrakech > Lisbon † | Catania > Valencia † (b); Cartagena > Lima † (b); Algiers > Barcelona † (b) | 1 → 3 | 14.6 → 12.1 | priced → priced |
| 119 | 3,900 x1 | Milan > Dusseldorf †; Halifax; Marrakech > Lisbon † | Toulouse > Marrakech † (b); Boston > Guadalajara † (b); Algiers > Barcelona † (b) | 2 → 3 | 15.3 → 9.6 | priced → priced |
| 120 | 3,800 x1 | Marrakech > Lisbon †; Halifax; Sofia > Frankfurt † | Catania > Valencia † (b); Copenhagen > Berlin † (b); Belgrade > Lisbon † (b) | 2 → 3 | 5.2 → 3.0 | priced → priced |
| 121 | 3,800 x1 | Warsaw > Cairo †; Guadalajara; San Jose > Medellin † | Prague > Malaga † (b); Fort Lauderdale > Boston (b); Paris > Madrid † (b) | 2 → 2 | 9.5 → 8.4 | priced → priced |
| 122 | 4,700 x1 | Copenhagen > Astana †; London > Vilnius †; Fort Lauderdale | Prague > Madrid > Casablanca † (b); Warsaw > Malaga † (b); Istanbul > Gothenburg † (b) | 2 → 3 | 22.5 → 11.4 | schedule → priced |
| 123 | 5,100 x2 | Budapest > Bari > Barcelona †; San Jose > Medellin †; San Jose > New York † | San Jose > Medellin †; Fort Lauderdale > Boston (b); Cabo San Lucas > Mexico City (b) | 3 → 1 | 14.6 → 8.8 | budget → priced |
| 124 | 5,100 x1 | Copenhagen > Astana †; London > Vilnius † | Istanbul > Gothenburg † (b); Warsaw > Malaga † (b); Madrid > Dusseldorf † (b) | 2 → 3 | 5.8 → 9.0 | priced → priced |
| 125 | 5,200 x2 | San Jose > New York †; San Jose > Medellin †; Cancun > Guatemala City † | San Jose > Medellin †; Fort Lauderdale > Boston (b); Cabo San Lucas > Mexico City (b) | 3 → 1 | 17.6 → 2.5 | budget → priced |
