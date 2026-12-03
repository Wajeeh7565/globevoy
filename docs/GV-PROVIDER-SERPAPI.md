# GV-PROVIDER-RESEARCH: SerpApi for flight and hotel pricing

First prepared on 3 December 2026 for the meeting on 4 December. Updated the same day with the measured results of all three trials:

| Trial | When (UTC) | Requests |
|---|---|---|
| First trial | 04:21 | 6 SerpApi |
| Trial A, flights | 04:49 | 6 SerpApi + 1 Ignav |
| Trial B, accommodation | 04:56 | 12 SerpApi + 12 Nuitée + 1 Nuitée hotel-type lookup |
| Final trial, Google Flights Deals | 05:42 | 1 SerpApi |

This is research only:
- production was not changed and nothing was deployed;
- no subscription was bought: 25 of the free plan's 250 monthly searches are used;
- raw responses stay on the owner's machine under `.cache/serpapi/` (git-ignored); none is committed, stored elsewhere or used for planning;
- Nuitée responses and amounts were never written down (see "Supplier data handling").

**The provider research phase is closed (3 December 2026).** The last live request was the approved Google Flights Deals request. Omio, Booking.com and Expedia remain prepared (`--only omio | booking | expedia`) but are not run, and no further live request is planned. Airbnb was dropped. Further work is engineering: see `docs/GV-PROVIDER-IMPLEMENTATION-PLAN.md`.

This research adds a provider layer to the 2 December Final Recommendation System Proposal (`docs/recs-v2/GV_REC_V2_STRATEGY.md`) and changes none of it: the V2 planner, joint itinerary optimisation, Ignav calendars, price calibration and Bradley–Terry value learning all stand.

The architecture, provider matrix, costs and roadmap are in `docs/GV-PROVIDER-HYBRID-DESIGN.md`.

How to read this report:
- **Measured** means it came from our own requests.
- **Documented** means SerpApi's or the supplier's own pages say it.
- **Assumed** and **hypothesis** are marked as such.

## Short answer

1. **Explore works for worldwide discovery, one region at a time** (measured). Europe gave 53 priced destinations in 28 countries, Asia 44 in 35, and North America weekends 57 in 9, with each request taking 2.6–6.5 s. Prices are the **total for the party** (4 same-date pairs, median ratio 2.0).
2. **Google Flights adds little to Ignav for verification** (measured, one route). Both returned 8 itineraries and the same cheapest price (C$636). 6 itineraries were identical at identical prices; each side had 2 the other lacked. Google's value is price insight (typical range, 61 days of history) and seller choice (Booking Options: 10 sellers, from C$626).
3. **The accommodation comparison cannot say which provider is cheaper.** Our audit found that the two sides did not price equivalent offers. Most importantly, Google prices hostels **per bed × guests**: 34 of 47 hostels cost exactly twice as much for 2 adults as for 1. Its "2 adults in a hostel" figures are therefore mostly two dorm beds, not a private room. What *is* measured:
   - **Speed:** Google 1.8 s on average against Nuitée 5.9 s (maximum 11.4 s).
   - **Coverage:** Nuitée has useful private-room hostel coverage (hostel types 203 and 264) but few shared dorms.
   - **Overlap:** name matching found only 24 of Google's 216 properties in Nuitée's results. That's a lower bound.
4. **Nuitée stays primary.** SerpApi Google Hotels or Booking.com remain candidates for a labelled fallback after a corrected comparison.
5. **Google Flights Deals gives a worldwide view in one request** (measured): 30 deals in 22 countries on five continents in 0.94 s. It is useful both as supplementary discovery and for "Surprise me". Its "discount" compares Google's price with Google's own "average price"; that is not verified savings, and GlobeVoy ranks by total trip affordability, not discount.
6. **No new commercial permissions exist yet** for SerpApi data: storage, display, optimisation and ML are all unconfirmed. Launch use depends on SerpApi's written answer; engineering that does not touch live SerpApi data proceeds now.

## Measured results (first trial)

| # | Request | HTTP / time | Size | What came back |
|---|---|---|---|---|
| 1 | Explore: YYZ, next 6 months, 1-week round trips, CAD, 1 adult, no region | 200 / 3.8 s | 72 KB | 85 destinations, 55 priced (65%), 53 distinct airports, 33 distinct start dates, 23 nonstop. **Countries: United States 74, Canada 6, Mexico 4, Bahamas 1.** Trips of 6–9 nights. Start dates mostly Dec–Jan (37 of 55). Prices C$223–1,077 (median C$598). Cheapest: Fort Lauderdale (shown as both "Miami" and "Fort Lauderdale") C$223 nonstop on Flair, Tampa C$294, Orlando C$330 |
| 2 | Google Flights: YYZ→LIS one way, 10 Feb 2027 | 200 / 3.1 s | 17 KB | 8 itineraries (4 "best", 4 "other"), all with booking tokens. Cheapest C$636 (BA via LHR, 1h30 or 3h15 connection). The only nonstop (TAP) costs C$1,149, 81% more. Price insights: "typical", typical range C$475–750, 61 days of history |
| 3 | Flight Calendar: same route, 10 Feb–12 Mar | 200 / 5.8 s | 3 KB | 31 of 31 dates priced, 14 flagged low. Minimum C$482 (16, 19, 21, 23 Feb…). 10 Feb = C$636, **identical to request 2** |
| 4 | Google Hotels: Lisbon, 10–15 Feb, 1 adult, cheapest first | 200 / 2.2 s | 145 KB | 18 properties on page 1, all with a 5-night total (C$80–148). Mostly hostels and guest houses; **0 with 3+ stars and rating 4.0+**. No per-site price list when sorted by price |
| 5 | Hotel Price Calendar: the cheapest property from 4 (a hostel) | 200 / 0.7 s | 7 KB | 31 of 31 nightly prices, all with after-tax values. C$19–36 before tax, C$21–42 after tax |
| 6 | Booking Options: cheapest flight from 2 | **400** / 0.05 s | 45 bytes | `Missing departure_id parameter.` Failed searches are not charged |

**What the trial established:**
1. **Explore is regional.** With no region it searches the area around the origin (North America from Toronto). A world-wide discovery feed needs one request per region: `arrival_area_id` (Europe `/m/02j9z` is SerpApi's documented example).
2. **Explore prices are round-trip.** Request 1 asked for round trips (`type=1`), and trips run 6–9 nights. Whether they are per person is **still unknown**: the trial used 1 adult. A 2-adult Explore call would settle it (not in the follow-up; it could replace request 3 if the owner prefers).
3. **Explore covers low-cost carriers** (Flair). Whether Ignav sells the same fares is part of the Ignav comparison.
4. **Calendar and Flights agree** for the same date (C$636 both). The calendar finds dates 24% cheaper in the same month.
5. **Google Flights returns far fewer itineraries than assumed** (8, not 50–100), but every one has layover airports and durations. The week-1 layover rule would pick BA via LHR with the 1h30 connection at C$636; the TAP nonstop at C$1,149 is far above the 15% direct premium.
6. **The hotel search was the wrong query, not proof that Lisbon is all hostels.** With 1 adult and "cheapest first", Google ranks dorm beds and hostels first. The follow-up uses 2 adults (priced per room), 3+ stars and rating 4.0+.
7. **Hotel tax handling is not consistent between endpoints.** The same hostel showed a 5-night total of C$80 (C$16 a night, before and after tax the same) in Google Hotels, but C$19 before tax and C$26 after tax for 10 Feb in the Hotel Price Calendar. For planning, use the calendar's after-tax figure and treat the list total as uncertain until the follow-up checks a hotel.
8. **Booking Options needs the original search parameters** (`type`, `departure_id`, `arrival_id`, `outbound_date`) with the `booking_token`. The follow-up reuses the stored token; it may have expired, which that request also shows.

**Limitations of the first trial:**
- one origin (Toronto), one route, one date, one city;
- 1 adult only, so "per person or total" is still open;
- the hotel was a hostel, so hotel seasonality for a private room is not yet measured;
- the Ignav search was not run at the same time; the comparison script reports the time gap;
- a single sample: prices and result counts will vary by day.

## The endpoints

| Endpoint | One request gives | Useful for GlobeVoy | Catches |
|---|---|---|---|
| **Google Travel Explore** (`google_travel_explore`) | From `departure_id`: destinations with `name`, `country`, coordinates, `destination_airport`, `start_date`, `end_date`, `flight_price`, `flight_duration`, `number_of_stops`, `airline`. Filters: `month`, `travel_duration` (1 weekend / 2 one week / 3 two weeks), `max_price`, `stops`, `interest`, `arrival_area_id` | **Discovery:** "where can I go from Toronto", with dates | **Measured:** 85 destinations (55 priced) per request, **one region per request**; one date per destination; round-trip prices; per person unknown; no hotel price |
| **Google Flights Deals** (`google_flights_deals`) | From an origin: discounted destinations with `price`, `average_price`, `discount_percentage`, dates, stops, airline | "Deal" cards and "Surprise me" | Not yet tested |
| **Google Flights** (`google_flights`) | Live flights for one route and date: price, segments and flight numbers, layovers (overnight flag), `price_insights` | Accuracy audit against Ignav; layover data; price-level labels | **Measured:** 8 itineraries; 61 days of price history; one call per leg |
| **Flight Calendar** (`google_flights_calendar`) | Price per date for one route, with a `low_price` flag | Flexible dates for a chosen route | **Measured:** 31 of 31 dates priced; matches Google Flights for the same date |
| **Google Hotels** (`google_hotels`) | About 18–20 properties per page: nightly and total price, rating, star class, `property_token`. Filters: `hotel_class`, `rating` (8 = 4.0+), `property_types` (14 = hostels), `sort_by` | Hotel totals from many sites, independent of Nuitée | **Measured:** with 1 adult and cheapest first, mostly hostels; tax treatment differs from the calendar |
| **Hotel Price Calendar** (`google_hotels_price_calendar`) | For one property: the best 1-night price per date, before and after tax | Seasonality per city | **Measured:** 31 of 31 dates with after-tax prices, in 0.7 s |
| **Booking Options** (`booking_token`) | Sellers, prices, separate-ticket flag, a Google redirect (`google.com/travel/clk`, POST) | Where a flight can be bought | Must be sent with the original search parameters; no commission |

## Useful data per request (measured)

| Request | Measured data points | Paid cost per request | Cost per useful data point | Cheaper permitted alternative |
|---|---|---|---|---|
| Explore (one region) | 55 priced destinations × date, stops, duration, airline | US$0.010–0.025 | **US$0.0002–0.0005 per priced destination** | None: nothing else gives origin-only discovery |
| Flight Calendar | 31 priced dates, one route | US$0.010–0.025 | US$0.0003–0.0008 per date | **Ignav cheapest-dates:** 31 dates for US$0.002 (about US$0.00006 per date, 5–12× cheaper) |
| Google Flights | 8 itineraries with layovers + 61 days of price history | US$0.010–0.025 | US$0.001–0.003 per itinerary | **Ignav one-way:** US$0.002 per search (itinerary count to be measured) |
| Google Hotels | 18 properties with totals, rating and class | US$0.010–0.025 | US$0.0006–0.0014 per property | Nothing permitted for storage today |
| Hotel Price Calendar | 31 nightly prices, one property | US$0.010–0.025 | US$0.0003–0.0008 per night | Nothing permitted for storage today |
| Booking Options | 0 (our error); to be measured | US$0.010–0.025 | — | Ignav booking links, US$0.002 |

On the free plan all of these are free up to 250 successful searches a month. Failed searches (like request 6) are not counted.

**Conclusion unchanged:** Explore and the two hotel endpoints give the most useful data per request, because nothing GlobeVoy may use today returns that information. For one route, Ignav gives calendar and live-flight data far more cheaply.

## Cost projections

Superseded by the measured trials. See section 10 of `docs/GV-PROVIDER-HYBRID-DESIGN.md` for the projections at 100–10,000 searches a month.

## Trial A: flights (measured)

### Explore by region

| Request | Destinations | Priced | Countries | Nonstop | Median price (C$) | Cheapest | Time |
|---|---|---|---|---|---|---|---|
| Europe, 1 week, 1 adult | 79 | 53 | 28 | 7 | 820 | Lisbon C$585 nonstop | 2.9 s |
| Asia, 1 week, 1 adult | 99 | 44 | 35 | 1 | 1,501 | Tokyo C$1,017 nonstop | 6.5 s |
| North America, weekend, 1 adult | 65 | 57 | 9 | 26 | 546 | Winnipeg C$193 nonstop | 2.6 s |
| Europe, 1 week, 2 adults | 79 | 51 | 28 | 5 | 1,624 | Lisbon C$1,169 nonstop | 4.8 s |

Findings:
- **The region ids work.** Europe (SerpApi's example) and our Wikidata ids for Asia (`/m/0j0k`) and North America (`/m/059g4`) were accepted. Four regional requests cover what one request without a region did not (first trial: 4 countries).
- **Prices are the party total.** Same destination and dates: Lisbon C$585 → C$1,169, Venice 817 → 1,595, Kazan 2,914 → 5,988, Egilsstaðir 868 → 1,760 (ratios 1.95–2.05). Only 4 of 51 destinations kept the same dates, because Explore chooses each party's cheapest dates separately.
- **Weekend trips are 1–4 nights** (49 of 57 are 2–3 nights) with many nonstop domestic options. This is a direct input for low budgets.
- **Ineligible destinations appear.** Russia makes up 11 of 79 European and 17 of 99 Asian destinations; Belarus also appears. GlobeVoy's existing entry-eligibility rules must filter Explore output.
- **Near-duplicates:** "Miami" and "Fort Lauderdale" share FLL. Deduplicate by airport.
- **Few nonstop options to Europe (7 of 53) and Asia (1 of 44)** from Toronto. The layover rule matters more for these regions.

### Google Flights against Ignav, sent at the same moment

| | Google (SerpApi) | Ignav |
|---|---|---|
| Itineraries | 8 | 8 (all usable) |
| Cheapest | C$636 (BA via LHR) | C$636 (BA via LHR) |
| Response time | 2.9 s | 3.3 s |
| Same itinerary, same price | 6 | 6 |
| Only on this side | AA4347 + IB212 + IB529 (C$665), Aer Lingus via DUB (C$747) | AA5020 + AA748 + IB529 (C$665), Royal Air Maroc via CMN (C$952) |

**Matching bug, fixed.** The first comparison reported 0 shared itineraries because Google writes "BA 504" while Ignav's segments gave "BA92 + 504" (later segments, and sometimes all segments, had no carrier code).
- `ops/serpapi/flight-match.mjs` now matches each segment on its flight number and checks carrier, airports and local departure time wherever both sides give them. It reports which of those it actually verified.
- `ops/serpapi/reprocess-flight-follow-up.mjs` re-ran the comparison on the saved results **without any new request**.
- That run kept no Ignav airports or times, so its matches are verified on flight numbers only. The fixed `follow-up.mjs` now keeps them for future runs.
- Tests: `tests/backend/serpapi-flight-match.test.mjs`.

### Booking Options (fixed)

The fresh token, sent with the route and date, returned **10 sellers in 7.0 s**:
- 3 airlines (British Airways C$636, American C$663, Finnair C$670) and 7 online agencies (FlightHub C$626, the cheapest, through Travomint C$830);
- no separate-ticket options;
- every link is a Google redirect opened by POST.

GlobeVoy earns nothing on any of them.

## Trial B: accommodation (measured, then audited)

Lisbon, Mexico City and Tokyo; 10–14 Feb 2027; 4 segments; each pair sent at the same moment. All 24 searches succeeded.

| Measure | Google Hotels (SerpApi) | Nuitée |
|---|---|---|
| Priced properties | 216 (18 per request, page 1, cheapest first) | 171 in the requested segments |
| Average and maximum time | 1.8 s / 3.9 s | 5.9 s / 11.4 s |
| After-tax total given | 100% of properties (after-tax total above before-tax for 198 of 216) | Taxes listed on 100% of offers |
| Fees paid at the property | Not shown in the list | Lisbon 40–83% of offers; Tokyo 0–22%; Mexico City 0–9% |
| Room type | Not given in the list | Private or shared, from room names: 25 shared offers in total (Lisbon 0, Mexico City 3, Tokyo 22) |
| Hostel coverage | Hostel filter works (property type 14) | Hostel types **203 and 264**. Private-room hostels: 14 Lisbon, 7 Mexico City, 12 Tokyo. Shared dorms in the dorm segment: 0 Lisbon, 1 Mexico City, 3 Tokyo |
| Refundable offers | Not shown in the list | 29–68% per search |
| Bookable through GlobeVoy | No | Yes (White Label), with commission |
| Overlap | 24 of Google's 216 properties matched in Nuitée by name (11%), a lower bound | |

### Methodology audit: why no price conclusion is possible

| Issue | Evidence | Effect |
|---|---|---|
| **Private room vs dorm bed** | For hostels in both Google searches, 34 of 47 cost exactly 2× for 2 adults (for example C$94 → C$189). Google prices hostels **per bed × guests**. The "hostel private room" segment compared two Google dorm beds with Nuitée private rooms | Hostel price comparisons are invalid. The large differences on matched hostels come from this |
| **Dorm segment not equivalent** | Google's 1-adult result doesn't say whether it is a bed or a room. Nuitée kept only shared or unknown rooms, and found almost none | Dorm prices can't be compared |
| **Different samples** | Google: the 18 **cheapest** (sorted by price). Nuitée: its first 30 in default order (`sort` not set) | Cheapest and median figures are biased against Nuitée |
| **Rating filter on one side only** | Google filtered rating 4.0+ (3.5+ budget) on the server. Nuitée had no rating filter; its well-rated share was computed afterwards but not applied to price figures | Segments are not the same quality |
| **Taxes and fees** | Nuitée totals added fees payable at the property only when they were in CAD, so Lisbon's city tax (likely in EUR) was probably left out. Whether Google's after-tax total includes city taxes is undocumented | Totals are not like for like |
| **Geography** | Google's "Tokyo hotels" included Machida and Mt Takao (far suburbs); Nuitée searched `cityName` Tokyo | Different areas |
| **Property matching** | Name tokens only (75% overlap). Different names across suppliers are missed; some matches compare different room types | Overlap and matched differences are unreliable |
| **Offer terms** | Nuitée's cheapest offer per hotel may differ from Google's lowest (refundability, breakfast); Google's lowest is often non-refundable | Not the same product |
| **Commission flag** | "100% with commission" counts offers where a commission field or `priceType: commission` is present, not the amount | Shows the field exists, nothing more |

**Corrected method (Trial B2, design only; no requests planned):**
1. Match properties by GPS (within 100 m) and name.
2. Compare the same room type and occupancy: a private double for 2 adults, or one dorm bed for 1 adult. Use room-level data: Booking.com's `rooms[]` with bed types (including bunk beds), or Google property details.
3. Compare totals with every tax and fee, including fees paid at the property, converted to one currency.
4. Use the same rating floor and the same refundability on both sides.
5. Sort both sides by price (Nuitée `sort: [{field: "price", direction: "ascending"}]`) over the same latitude and longitude radius.

### Supplier data handling

- **Nuitée:** no Nuitée response or amount was written. The local `summary.json` in the accommodation folder does contain **derived** Nuitée-relative price differences (percentages). Whether Nuitée permits keeping derived comparisons is **unconfirmed**. Nuitée's written answer covers the Price Index; its terms for live rates have not been reviewed. So:
  - these percentages are not reproduced in this report or the meeting document;
  - the folder must not be committed or shared;
  - we recommend deleting the `nuitee` and `overlap` fields from that local file after the meeting unless Nuitée confirms in writing.
- **SerpApi:** raw responses stay local. The Google figures quoted here are for internal evaluation; whether they may be stored or shown is unconfirmed.

### The missing AWS dependency (investigated, not re-run)

`NUITEE_SECRET_ID` makes the Nuitée module read the key through `@aws-sdk/client-secrets-manager`:
- **In Lambda** that works, because Lambda's Node.js runtime includes AWS SDK v3.
- **On this machine** it fails, because the repository declares no npm dependencies. `package.json` has none, and the `globevoy-serpapi` worktree has no `node_modules`. Hence `MODULE_NOT_FOUND`.

The workaround you used (reading the secret with the AWS CLI into `NUITEE_API_KEY`) is right. The trial script now says this in its error message, with the alternative `npm install --no-save @aws-sdk/client-secrets-manager`. No production change is needed. `docs/GV-ACCOUNT-705C.md` already recommends vendoring pinned SDK clients in release packages.

## Additional SerpApi engines (documented; Deals measured in the next section)

| Engine | One request gives (documented) | Price basis | Booking | Official alternative and affiliate | Integration effort | Fit for GlobeVoy |
|---|---|---|---|---|---|---|
| **Google Flights Deals** (`google_flights_deals`) | From an origin (no region parameter): deals with price, usual price, discount %, dates, stops, airline. Count undocumented | Not stated (Explore is party total) | Google Flights link only | None needed: deals are verified by Ignav | Low | "Surprise me" and special-opportunity cards, a possible one-request worldwide view. Codes differ from Explore: `travel_duration` 1 = 1 week, 2 = weekend |
| **Omio** (`omio`) | Trains, buses (including car-pooling), flights and ferries between two Omio place ids; duration, operator, segments, layovers, tickets left, price, `booking_link` | Includes taxes, whole party | Link to Omio (not on round-trip outbound results) | Omio has an affiliate programme (**to confirm** terms) | Medium: needs a mapping from our registry cities to Omio place ids (no lookup engine documented) | Ground legs for multi-city trips in Europe (for example Lisbon–Porto, Berlin–Prague) and cheaper low-budget trips |
| **Booking.com** (`booking`) | Up to 100 properties per page; `rooms[]` (name, type, beds, bed options incl. **bunk bed**, size), `taxes_and_fees`, free cancellation (with deadline), meal plan, availability | Whole stay; taxes and fees **separate** | Property page on Booking.com | Booking.com affiliate programme and its own partner API (**to confirm**; usually the compliant route) | Medium | The only engine with **room-level** data, so the one that can separate dorm beds from private rooms. Best reference for Trial B2 |
| **Expedia Hotels** (`expedia_hotels`) | Up to 100 properties per page; total, nightly average, `price_note` (for example "Total with taxes and fees"), refundable highlights | Whole stay; basis in `price_note` | Property page on Expedia | Expedia Group affiliate programme / partner API (**to confirm**) | Low | Second price reference; no room data |
| **Airbnb** (`airbnb`) | Up to 18 listings per page; whole-stay price with `price_qualifier` and breakdown; `room_type` entire home or **private room** | Whole stay | Listing page on Airbnb | No current affiliate programme known (**assumption**: Airbnb closed its programme; confirm) | Low | Private rooms in homes for low budgets; no revenue route |

Common points:
- All of these count against the same SerpApi monthly quota (pricing page; no per-engine rates).
- SerpApi doesn't say whether the Legal US Shield covers non-Google engines. Ask before use.
- Each underlying site has its own terms, which likely restrict automated collection (**assumption**). Official affiliate or partner APIs from Omio, Booking.com and Expedia are the lower-risk route for anything shown to customers or stored.

## Final trial: Google Flights Deals (measured)

One request on 3 December 2026 at 05:42 UTC (`--only deals`): from YYZ, round trips, 1 adult, CAD. The raw response stays local (`.cache/serpapi/2026-12-03T05-42-09-867Z-final-trial-deals`).

| Measure | Result |
|---|---|
| HTTP / time / size | 200 / **940 ms** / 37.6 KB |
| Deals | **30**, all from YYZ |
| Countries | **22**, on five continents: Europe 18, the Americas 8, Africa 2, Asia 1, Oceania 1 |
| Price range, median | C$585–1,570; median **C$850**. 5 deals under C$700 and 23 under C$1,000 |
| Reported discount | 33–61%; median **36%** |
| Stops | 5 nonstop, 18 one-stop, **7 two-stop** |
| Trip length | 6–9 nights (6: 10, 7: 11, 8: 3, 9: 6) |
| Departure dates | 10 Dec 2026 to 15 May 2027 |
| Fields | `price`, `average_price`, `discount_percentage`, `outbound_date`, `return_date`, `departure_airport_code`, `arrival_airport_code`, `flight_duration` (minutes), `stops`, `airline`, `airline_code`, `flight_link`, `serpapi_flight_link`, `thumbnail`, `description`, `highlights`, `destination_id` |

Examples, each a 1-adult round trip from YYZ:
- Praia (Cape Verde): C$984, against a reported average of C$2,501, 1 stop.
- Samaná (Dominican Republic): C$625, against C$1,138, nonstop.
- Malé (Maldives): C$1,273, against C$2,313, 1 stop.

**What this shows:**
- **Worldwide in one request.** Explore needs one request per region (about 4–7 per origin). Deals spans every continent in one. Only 5 of its 18 European airports (SVQ, KEF, LIS, HAM, MLA) are among the 53 airports Explore's Europe request priced. So Deals adds destinations, notably long-haul and less obvious ones: Praia, Samaná, Knock, Menorca, Montenegro.
- **It is a sample, not a market.** 30 deals, selected by Google for their discount, with fixed dates. It cannot answer "where can I go for C$900 in March" the way Explore and the fare map can.
- **The discount is Google's claim, not verified savings.** `average_price` is Google's own reference and is undocumented. GlobeVoy never shows it as savings, never ranks by it, and verifies every price live with Ignav before showing a trip. If it is shown at all, it is as a label citing the source ("Google Flights reports this fare is below its usual price"), subject to SerpApi's display permission.
- **Quality filtering is needed.** 7 of 30 have two stops; the layover rule and Explore's stop and duration filters apply. Destinations still pass the entry-eligibility and travel-advisory filters (for example Caracas).
- **Price basis.** The request was for 1 adult; given Explore's measured party totals, the price is assumed to be a party total. That is unverified for Deals, and every shown price is re-verified with the real party.
- **Cost.** One canonical request per origin shares SerpApi's free one-hour cache across every customer in that hour: at most 24 requests per origin per day, far fewer in practice. That is within the cost projections in the hybrid design (section 10).

**Role:** a supplementary worldwide candidate source, merged into the same candidate pipeline as Explore and the fare map, and the input for "Surprise me". It is optional after launch, behind its own flag and shadow test.

## Final targeted trial (run per provider; Deals done, the rest prepared)

`ops/serpapi/final-trial.mjs`, at most **7** requests. Airbnb was dropped by owner decision (3 December). Each provider runs on its own with `--only`, so a mode can be run as soon as its evaluation is permitted.

The script:
- sends nothing without `--live`;
- refuses to run without `SERPAPI_API_KEY`, or with an unknown or missing mode;
- writes raw responses to `.cache/serpapi/` under the folder it runs from, so run it from the repository root.

`tests/backend/serpapi-final-trial-modes.test.mjs` checks the modes and the cap.

| # | Mode | Engine | Request | Answers |
|---|---|---|---|---|
| 1 | `deals` | Flights Deals | YYZ, round trips, any date | Deal count, regions, discount, price basis |
| 2 | `omio` | Omio | Berlin → Munich (SerpApi's documented place ids 376217 → 376946), 1 adult | Modes and prices in one search |
| 3 | `omio` | Omio | Same, 2 adults | Party total or per person |
| 4 | `omio` | Omio | Same, round trip | Round-trip structure (`total_price` on returns) |
| 5 | `booking` | Booking.com | Lisbon, 2 adults, 1 room, cheapest first, rating 8+ | Room-level data, taxes and fees, cancellation |
| 6 | `booking` | Booking.com | Lisbon hostels (`nflt=ht_id=203`), 1 adult | Dorm beds vs private rooms at room level |
| 7 | `expedia` | Expedia Hotels | Lisbon, 2 adults, cheapest first, rating 8+ | Totals and their tax basis |

**Status (3 December):**
- **Deals:** approved and **run** (1 request, results above). The result is used for evaluation only: nothing is stored beyond the local cache, shown or used for planning.
- **Omio, Booking.com, Expedia:** prepared and dry-run only. They are not run until their evaluation is permitted. Development does not wait for them: their adapters can be built against SerpApi's documented response shapes and synthetic fixtures (see `docs/GV-PROVIDER-IMPLEMENTATION-PLAN.md`).

Hotel dates match Trial B (10–14 Feb 2027). Omio routes can be changed with `--omio-from` and `--omio-to` (the ids appear in omio.com search links). The dry run of every mode was validated with nothing sent.

Commands. Run each one from the repository root, in a PowerShell window where you have set `$env:SERPAPI_API_KEY` yourself; a live run never prints the key. Add `--dry-run` instead of `--live` to see the requests without sending them.

```powershell
node ops/serpapi/final-trial.mjs --only deals --live      # 1 request (run on 3 December)
node ops/serpapi/final-trial.mjs --only omio --live       # 3 requests (not yet approved)
node ops/serpapi/final-trial.mjs --only booking --live    # 2 requests (not yet approved)
node ops/serpapi/final-trial.mjs --only expedia --live    # 1 request (not yet approved)
node ops/serpapi/final-trial.mjs --only all --live        # all 7 (not yet approved)
```

## Prices and limits

| Plan | Price | Searches a month | Per search | Per hour | Legal Shield |
|---|---|---|---|---|---|
| Free | $0 | 250 | — | 50 | No |
| Starter | $25 | 1,000 | $0.025 | 200 | No |
| Developer | $75 | 5,000 | $0.015 | 1,000 | No |
| Production | $150 | 15,000 | $0.010 | 3,000 | Yes |

How searches are counted:
- Only successful searches count; errors and failures are free.
- **Empty results still count.**
- An identical search within 1 hour comes from SerpApi's cache for free.
- There is no published overage rate.

## Terms and legal risk

| Question | SerpApi's terms |
|---|---|
| Commercial use | Allowed as a customer. Reselling the service needs written permission |
| Storing results in our database | **Not stated** |
| Using results for optimisation or ML | **Not stated** |
| Showing results to customers | **Not stated** |
| Who owns the data | **Not stated** (the data comes from Google) |
| SerpApi's own retention | 31 days. "ZeroTrace" (no retention) only on enterprise plans |
| Legal US Shield | Production plan and above: SerpApi takes liability for scraping claims up to US$2 million, US courts only, and only if our use is lawful |

**Litigation:** Google sued SerpApi in December 2025. On 20 July 2026 the court dismissed key copyright-law (DMCA) claims but let Google amend part of the case; the current status is unconfirmed. Reddit has a separate suit. Google's own terms forbid automated access.

**Ask SerpApi in writing:**
- May results (Explore, Hotels, Hotel Price Calendar) be stored?
- May they be used for planning and model training?
- May they be shown to customers?
- For how long may they be kept?

## Recommended setup

See `docs/GV-PROVIDER-HYBRID-DESIGN.md`: the provider selection matrix (section 3), what to include at launch versus Recommendation V2 (section 16), and supplier compliance (section 15).

## Separate: supplier compliance (Nuitée)

This is not part of the SerpApi decision.

Nuitée has answered in writing:
- Price Index data **cannot be cached or stored, including in DynamoDB**;
- it **cannot be used as input to our own optimisation or hotel estimates**.

Production currently runs with `PRICE_INDEX_STORAGE=on` and `PRICE_INDEX_PLANNING=on`, which conflicts with that answer.

**Recommendation:** switch those flags off again, using the containment already built (GV-HOTEL-COMPLIANCE-002). This report does not cover how a supplier might detect stored data.

### A permitted hotel pricing alternative (usable now)

The goal is planning-time hotel **price ranges** per city and month, without any Nuitée price stored or used as an input.

1. **Start from GlobeVoy's own regional nightly figures**, already in the code and independent of Nuitée.
2. **Place each city high or low within its region** using inputs GlobeVoy may use:
   - city size and Group 1 / Group 2 (own data);
   - property counts and ratings from GlobeVoy's Agoda partner feed summary (counts and ratings only; it has no prices);
   - rental price levels from Inside Airbnb where available (open licence, CC BY 4.0, with attribution).
3. **Seasonality** from:
   - the month-by-month level of GlobeVoy's own stored Ignav flight prices (storage permitted in writing);
   - Eurostat's accommodation price index for Europe;
   - known holidays and events.
4. **Plan with ranges, not one number:** for example "C$70–120 a night for a well-rated private room". Trips whose range is wide need more budget headroom before they get a live check.
5. **Check each shown trip live with Nuitée** (permitted), without keeping the result.
6. **Later, once SerpApi confirms storage and planning use in writing:** replace steps 2–3 with real Google Hotels totals and Hotel Price Calendar curves per city.

Success measure for the alternative: the share of trips that pass their live hotel check. Record only "passed / failed on hotels", never the Nuitée amount. The containment had already removed hotel amounts from analytics; the reversal brought them back, so this needs to be switched off again too.

## Sources

- SerpApi:
  - [Google Travel Explore](https://serpapi.com/google-travel-explore-api), [Google Flights Deals](https://serpapi.com/google-flights-deals-api), [Google Flights](https://serpapi.com/google-flights-api)
  - [Price insights](https://serpapi.com/google-flights-price-insights), [Booking options](https://serpapi.com/google-flights-booking-options), [Flight Calendar](https://serpapi.com/google-flights-calendar-api)
  - [Google Hotels](https://serpapi.com/google-hotels-api), [Hotel property types](https://serpapi.com/google-hotels-property-types), [Hotel Price Calendar](https://serpapi.com/google-hotels-price-calendar-api)
  - [Pricing](https://serpapi.com/pricing), [Terms](https://serpapi.com/legal) (updated 27 Aug 2026), [Search API (cache)](https://serpapi.com/search-api)
- Litigation coverage: [Search Engine Journal](https://www.searchenginejournal.com/court-dismisses-googles-dmca-claims-against-serpapi/583033/), [Search Engine Land](https://searchengineland.com/google-loses-key-dmca-claims-against-serpapi-in-scraping-lawsuit-483185)
- Measured: the first six-request trial, 2026-12-03 04:21 UTC (raw responses local only, not committed)
- Internal: GV-HOTEL-COMPLIANCE-002 (containment), `docs/recs-v2/PRICE_GAP_INVESTIGATION_NOV30.md`, the final recommendation proposal, and the 2–3 December meeting notes
