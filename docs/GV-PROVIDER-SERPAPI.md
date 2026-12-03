# GV-PROVIDER-RESEARCH: SerpApi for flight and hotel pricing

First prepared on 3 December 2026 for the meeting on 4 December. Updated the same day with the **measured results of the first six-request trial** (run 2026-12-03 04:21 UTC on the free plan).

This is research only:
- production was not changed and nothing was deployed;
- no subscription was bought;
- six SerpApi requests were made on the free plan. The raw responses stay on the owner's machine under `.cache/serpapi/` (git-ignored); none is committed, stored elsewhere or used for planning;
- the identical Ignav search and the six-request follow-up are **prepared, not run** (see "Next").

## Short answer

SerpApi is still worth pursuing, and **Google Travel Explore is still the most interesting part for GlobeVoy**, with one correction from the trial: **one Explore request covers one region, not the world.** Without a region it returned 85 destinations, 55 with prices, but only from four countries (United States, Canada, Mexico, Bahamas). Discovery across Europe and Asia therefore needs one request per region, which roughly triples the request count in the cost projection. The follow-up measures the region requests.

Measured so far:
- **Explore:** 55 priced destinations with dates, stops and airline from one request in 3.8 s. Strong for discovery, but regional.
- **Flight Calendar:** 31 of 31 dates priced. The cheapest date (C$482) is 24% below the requested date (C$636), and the requested date matches the Google Flights price exactly.
- **Google Flights:** only 8 itineraries (not the 50–100 assumed from the docs), but full layover detail and 61 days of price history.
- **Google Hotels (cheapest first, 1 adult):** 18 properties, almost all hostels and guest houses; **none** was 3-star and rated 4.0 or more.
- **Hotel Price Calendar:** 31 of 31 nightly prices, with before- and after-tax values.
- **Booking Options:** failed (HTTP 400) because of our request, not SerpApi: the token was sent without the original search parameters. Fixed in both scripts.

What SerpApi does **not** do (unchanged):
- it doesn't replace Ignav for live checks: it is 5–12× more expensive per request;
- its booking links are Google redirects that earn GlobeVoy nothing;
- its terms say nothing on storing results or using them for planning or ML.

**Recommendation:**
1. Run the six-request follow-up and the one Ignav comparison search.
2. Ask SerpApi in writing about storage and planning use.
3. Decide on a paid plan only after both. Until SerpApi answers, use results live only.

The supplier compliance issue (Nuitée) is kept separate, at the end. A permitted hotel pricing alternative is set out there.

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

## Cost projections (revised for regional Explore)

Assumed discovery refresh per origin per week:
- Explore: 4 regions (nearby, Europe, Asia, Caribbean and Latin America) × 1-week trips, plus a weekend run for the nearby region = **5 requests a week, about 22 a month per origin**;
- Ignav calendars only for the 10–20 destinations Explore shortlists, plus live checks as today.

| Origins | Explore requests a month | SerpApi plan | SerpApi cost | Ignav (calendars + live checks) |
|---|---|---|---|---|
| 1 (Toronto) | about 22 | Free | US$0 | about US$9 |
| 10 | about 220 | Free (tight; no room for audits) | US$0 | about US$20 |
| 10, with interests (beaches, museums…) | about 400 | Starter (1,000) | US$25 | about US$20 |
| 50 | about 1,100 | Developer (5,000) | US$75 | about US$50 |

The region count is the biggest unknown: if the Europe and Asia requests each return as many destinations as the first one, 4 regions is enough. If they return few, more region or country requests are needed.

**All of this assumes SerpApi permits storing and planning with Explore results.** Without written permission Explore can only run live, per customer search: 1–2 requests per search (the customer's region, plus nearby), US$0.01–0.05 per search, or about US$5–25 a month at 500 searches. Live use also adds 3–4 seconds per Explore request.

## Next: follow-up test and Ignav comparison (prepared, not run)

### Follow-up: at most six SerpApi requests

`ops/serpapi/follow-up.mjs` (`--first-run <folder of the first trial>`, `--dry-run` to print the requests):

| # | Request | Answers |
|---|---|---|
| 1 | Explore, YYZ, 1-week trips, **Europe only** (`arrival_area_id=/m/02j9z`) | How many European destinations and dates one request gives |
| 2 | Explore, YYZ, 1-week trips, **Asia only** (`arrival_area_id=/m/0j0k`) | Same for Asia. SerpApi documents no Asia id; this id is our assumption, so the request also tests it |
| 3 | Explore, YYZ, **weekend trips** (`travel_duration=1`), no region | Short trips for small budgets, compared with the 1-week run |
| 4 | Google Hotels, Lisbon, 10–15 Feb, **2 adults, 3+ stars, rating 4.0+**, cheapest first | Whether well-rated private-room hotels are priced and how many |
| 5 | Hotel Price Calendar for the cheapest **private-room** hotel from 4 (3+ stars, 4.0+, no hostel/dorm in the name) | Seasonality for a hotel GlobeVoy would actually book; the calendar's price against request 4's |
| 6 | Booking Options, **corrected**: the stored token from the first trial plus `type`, `departure_id`, `arrival_id`, `outbound_date` | Sellers, prices, link type; whether a token from hours earlier still works |

### The identical Ignav search: one request

`ops/serpapi/compare-ignav.mjs --first-run <folder>` makes **one** Ignav one-way search (US$0.002, within the 1,000 free) with the same route, date, party and currency as the trial's Google Flights request. It matches itineraries by flight numbers and reports:
- the cheapest price on each side and the difference;
- the itineraries found by only one side (for example, low-cost carriers);
- the hours between the two searches. Prices move, so a gap of more than a day makes the comparison indicative only.

It was **not run**: no Ignav key is configured on this machine, and the key must not be pasted into chat. Run it where the key is already available:

```powershell
$env:ENABLE_IGNAV_FLIGHTS = "true"; $env:IGNAV_API_KEY = "<key>"; node ops/serpapi/compare-ignav.mjs --first-run .cache/serpapi/2026-12-03T04-21-18-737Z
```

Both scripts write only under `.cache/serpapi/`.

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

## Does it solve our problems?

- **Discovery and flexible dates: yes for one region per request, measured.** 55 priced destinations from one request. World-wide discovery needs several regional requests; the follow-up measures Europe and Asia.
- **Flight price accuracy: partly.** Google's calendar and flight prices agree with each other. The Ignav comparison will show whether Google finds cheaper or different flights (for example, low-cost carriers) than Ignav.
- **Hotel prices: probably, with permission.** The calendar gives 31 after-tax nightly prices per request. Whether well-rated hotels are covered as well as hostels is the follow-up's question. **Only usable after SerpApi confirms storage and planning use.**
- **Booking revenue: no.** Neither SerpApi nor Ignav pays commission.

## Recommended setup

| Job | Provider |
|---|---|
| Destination discovery (origin and budget, no destination) | **SerpApi Explore**, one request per region: live now; stored use only with written permission |
| Live flight checks, booking links, six-month calendars for shortlisted routes | **Ignav** (keep) |
| Live hotel checks | **Nuitée**, live only, nothing stored |
| Hotel price ranges for planning | **Permitted model** (below) now; SerpApi Hotels and Hotel Price Calendar later, with permission |
| Accuracy audit, "good price" and "deal" labels | SerpApi Google Flights (price insights) and Flights Deals, a small sample |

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
