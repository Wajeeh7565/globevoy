# GV-PROVIDER-RESEARCH: SerpApi for flight and hotel pricing

Prepared on 3 December 2026 for the meeting on 4 December.

This is research only:
- production was not changed;
- no subscription was bought;
- no data was collected;
- **no live calls were made.** No SerpApi key exists yet, so every field below comes from SerpApi's published documentation.

A six-request trial is ready to run once the free account exists (see "The trial").

## Short answer

SerpApi is worth a free trial, and **Google Travel Explore is the most interesting part for GlobeVoy**. One request takes only a departure city and returns a list of destinations, each with a flight price, date, stops and duration, across the next six months. That matches how GlobeVoy customers search (origin and budget, no destination), and it may replace much of the paid calendar collection for *discovery*.

What SerpApi does **not** do:
- it doesn't replace Ignav for live checks: it is 5–12× more expensive per request;
- its booking links are Google redirects that earn GlobeVoy nothing;
- its terms say nothing on storing results or using them for planning or ML.

Google's lawsuit against SerpApi is also still partly alive.

**Recommendation:**
1. Run the six-request trial.
2. Ask SerpApi in writing about storage and planning use.
3. Decide on a paid trial only after both.

The supplier compliance issue (Nuitée) is kept separate, at the end. A permitted hotel pricing alternative is set out there.

## The endpoints (from SerpApi's docs)

| Endpoint | One request gives | Useful for GlobeVoy | Catches |
|---|---|---|---|
| **Google Travel Explore** (`google_travel_explore`) | From `departure_id` alone: a list of `destinations`, each with `name`, `country`, coordinates, `destination_airport`, `start_date` (and end date), `flight_price`, `flight_duration`, `number_of_stops`, `airline`. `month=0` means the next 6 months. `travel_duration` 1 weekend / 2 one week / 3 two weeks; filters `max_price`, `stops`, `interest` (beaches, museums, history, outdoors, skiing), `arrival_area_id` (a region or country) | **Discovery:** "where can I go from Toronto" in one call, with dates. Directly fits the origin-and-budget search and hidden-gem exploration | Number of destinations per request **not documented**; per person or total **not documented**; no hotel price; no booking token; one date per destination in the sample |
| **Google Flights Deals** (`google_flights_deals`) | From an origin: `deals` with destination, `price`, `average_price`, `discount_percentage`, `outbound_date` / `return_date`, stops, airline, `flight_link` (a Google Flights URL) | "Good deal now" cards and a "Surprise me" feature; a price-drop signal | Deals only (not every destination); per person or total not documented |
| **Google Flights** (`google_flights`) | Live flight list for one route and date: price, every segment and flight number, layovers (overnight flag), emissions, `price_insights` (low/typical/high, typical range, daily price history) | Accuracy audit against Ignav; layover data; price-level labels | One search per leg; round trips need a second call |
| **Flight Calendar** (`google_flights_calendar`) | Price per date for one route over a range, with a `low_price` flag | Flexible dates for a chosen route | One route and trip length per call; maximum range unconfirmed |
| **Google Hotels** (`google_hotels`) | About 20 properties per page for a city, dates and party: nightly and **total** price (before-tax values too), prices by site, rating, star class, location, `property_token` | Real hotel totals from many sites, independent of Nuitée | Whether tax is included depends on the market; no room availability flag |
| **Hotel Price Calendar** (`google_hotels_price_calendar`) | For one property: the best 1-night price for **each date** in a range (up to 3 years out), with before- and after-tax prices when Google has them | Seasonality per city: one call shows a property's whole price curve | Needs a `property_token` from Google Hotels; 1-night prices; future dates may be missing |
| **Booking Options** (`booking_token`) | Sellers, prices, bag prices, separate-ticket flag, and a `booking_request` to Google's redirect (`google.com/travel/clk`, opened with POST) | Shows where a flight can be bought | No affiliate commission; some options are phone-only |

## Useful data per request (not just cost per request)

Each request is one SerpApi search (US$0.010–0.025 on paid plans; free for 250 a month). The comparison is by **how much planning information** each request returns.

| Request | Data points per request (from docs; the trial will measure) | Replaces |
|---|---|---|
| Explore, origin only, next 6 months | **Many destinations** (count undocumented; the trial measures it) × (price + date + stops + duration + airline) | Dozens of Travelpayouts reads and part of the calendar collection, for **discovery only** |
| Flights Deals | Several discounted destinations with dates and typical prices | A "deals" feed |
| Flight Calendar | About 30 dates × price for one route | 1 Ignav cheapest-dates request (31 dates for US$0.002) |
| Google Flights | All flights for one route and date (often 50–100) + price insights | 1 Ignav one-way request (US$0.002) |
| Google Hotels | About 20 properties × total, rating and class (more pages cost more) | Nothing permitted today: Nuitée prices may not be stored |
| Hotel Price Calendar | About 30 dates × nightly price for one property | Nothing permitted today |
| Booking Options | Sellers and prices for one flight | Ignav booking link (US$0.002) |

**Explore and the two hotel endpoints give the most useful data per request**, because nothing GlobeVoy may use today returns that information at all. For one route, Ignav gives the same calendar and live-flight data at a fifth to a twelfth of the price. If the trial confirms Explore returns, say, 50+ priced destinations with dates, then a few Explore calls per origin per week could feed discovery. Ignav would then check only the shortlisted routes:

- **Discovery:** Explore. About 4 calls per origin per week (one per trip length or interest), roughly 17 a month per origin.
- **Six-month calendars:** only for the 10–20 destinations Explore surfaces, on Ignav (US$0.002 per 31 days).
- **Live checks:** Ignav, as today.

Rough monthly cost of that mix:

| Origins | Explore searches a month | SerpApi plan | Ignav (calendar for top destinations + live checks) |
|---|---|---|---|
| 1 (Toronto) | about 17 | Free | about US$9 |
| 10 | about 170 | Free | about US$20 |
| 50 | about 850 | Starter (US$25) | about US$50 |

This only holds if SerpApi permits storing and planning with Explore results. Without that, Explore can only be used live, per customer search: 1 Explore call per search is US$0.01–0.025, so 500 searches cost US$5–12.50 a month.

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

- **Discovery and flexible dates: potentially yes, with Explore.** This is the strongest fit. It needs the trial to confirm how many destinations and dates one request returns, and whether prices are per person.
- **Flight price accuracy: partly.** GlobeVoy's 1.89× gap is between cached Travelpayouts prices and live Ignav prices. Ignav's live prices are already bookable. The trial compares Google's cheapest acceptable flight with Ignav's for the same request.
- **Hotel prices: yes, with permission.** Google Hotels and the Hotel Price Calendar give city- and season-level totals from many sites. **Only usable after SerpApi confirms storage and planning use.**
- **Booking revenue: no.** Neither SerpApi nor Ignav pays commission.

## The trial (ready; free plan; 6 requests)

`ops/serpapi/compare-sample.mjs` makes **at most six** requests with the key from the free account (`SERPAPI_API_KEY`, never committed). Raw responses are saved only under `.cache/serpapi/`, which git ignores; do not commit them. `--dry-run` prints all six requests without sending anything.

| # | Endpoint | Request |
|---|---|---|
| 1 | Explore | YYZ, next 6 months, 1-week round trips, CAD, 1 adult |
| 2 | Google Flights | YYZ→LIS one way, 10 Feb 2027 (`--to explore` uses Explore's cheapest destination instead) |
| 3 | Flight Calendar | Same route, 31 days from 10 Feb |
| 4 | Google Hotels | Lisbon, 10–15 Feb 2027, cheapest first |
| 5 | Hotel Price Calendar | The cheapest property from #4, 31 days |
| 6 | Booking Options | The cheapest flight from #2 |

The summary it prints, per request:
- size of the response;
- **Explore:** destinations, priced share, countries, distinct dates, nonstop count, the 8 cheapest, and every field name seen;
- **Flights:** the 5 cheapest with flight numbers and layovers, plus price insights;
- **Flight Calendar:** priced dates, minimum, low-price dates, and the price for request 2's date;
- **Hotels:** properties with totals, the number rated 4+ out of 5 with 3+ stars, and the 5 cheapest totals with before-tax values;
- **Hotel Price Calendar:** dates, after-tax coverage, minimum and maximum;
- **Booking Options:** sellers, prices, separate tickets, and the link type.

Then make **one** Ignav one-way search for the same route, date, currency and party (US$0.002) with the existing tooling and compare.

**Questions the trial answers:**
1. How many destinations does one Explore call return, over how many dates, and are prices per person?
2. Do Explore and Flight Calendar prices match Google Flights for the same date?
3. Does Google find a cheaper or better flight than Ignav for the same request?
4. Do hotel totals include tax in the Canadian market?
5. How much does one property's price change across a month?

## Recommended setup

| Job | Provider |
|---|---|
| Destination discovery (origin and budget, no destination) | **SerpApi Explore**: trial now; stored use only with written permission |
| Live flight checks, booking links, six-month calendars for shortlisted routes | **Ignav** (keep) |
| Live hotel checks | **Nuitée**, live only, nothing stored |
| Hotel price ranges for planning | **Permitted model** (below) now; SerpApi Hotels and Hotel Price Calendar later, with permission |
| Accuracy audit, "good price" and "deal" labels | SerpApi Google Flights and Flights Deals, a small sample |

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
  - [Google Hotels](https://serpapi.com/google-hotels-api), [Hotel Price Calendar](https://serpapi.com/google-hotels-price-calendar-api), [Property details](https://serpapi.com/google-hotels-property-details)
  - [Pricing](https://serpapi.com/pricing), [Terms](https://serpapi.com/legal) (updated 27 Aug 2026), [Search API (cache)](https://serpapi.com/search-api)
- Litigation coverage: [Search Engine Journal](https://www.searchenginejournal.com/court-dismisses-googles-dmca-claims-against-serpapi/583033/), [Search Engine Land](https://searchengineland.com/google-loses-key-dmca-claims-against-serpapi-in-scraping-lawsuit-483185)
- Internal: GV-HOTEL-COMPLIANCE-002 (containment), `docs/recs-v2/PRICE_GAP_INVESTIGATION_NOV30.md`, the final recommendation proposal, and the 2–3 December meeting notes
