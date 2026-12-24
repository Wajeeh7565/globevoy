# GV-WL-001: White Label flight and hotel searches

One booking flow. GlobeVoy's checklist is the main path and partner searches support it:

- Booking page: each flight has its own booking button and "Compare flights". The trip summary has
  one "Compare all flights", which searches the whole route. Hotels keep Nuitée first, then Agoda.
- "Book this flight" appears only when GlobeVoy has a direct link for that flight. Otherwise the
  button says "Find this flight", because it opens a search.
- Recommendations and Explore More cards have no partner links, so each has one next step.
- A failed live price check offers one search: the whole route, or each city's hotels if it was
  the hotel rates that failed.

Links are filled in with the airports, dates, travellers and rooms. No API is called for them and
no price is shown.

| Partner | Used for | Link |
|---|---|---|
| Travelpayouts White Label | flights | `flights.globevoy.com/?flightSearch=YYZ1405LIS1905YYZ2&currency=CAD` |
| Nuitée White Label | hotels, one search per stop | `globevoy.nuitee.link/hotels?placeId=…&checkin=…&checkout=…&occupancies=…` |
| Agoda | hotel comparison | GlobeVoy's existing partner id |

## Switches

They are attributes on the `white-label.js` tag in `results.html` and `booking.html`:

- `data-hotels="true"`: on.
- `data-flights="true"` enables comparison on `flights.globevoy.com`. Set it to `false` on both pages to disable flight links independently.

Changing a page also needs its new hash in `ops/frontend/page-layout.json`.

## Rules

- The whole trip is one flight search for up to five connected flights. A train leg or a change
  of airport breaks the search, so only the separate flights are offered.
- No flight link for more than nine travellers, or dates more than 330 days ahead.
- No hotel link when children's ages or the room split are unknown.
- The booking page keeps the exact flight and the chosen hotel first; searches come second.
- Direct flight links (Ignav) pay no commission; the comparison searches can.
- The booking page carries one baggage notice, because Travelpayouts can label a paid bag "Baggage included".
- `white-label-cities.js` maps the 1,000-city registry and 21 newer cities to Google place and Agoda ids, checked by distance.
  Dalat and Hoi An have no safe Google match and use Agoda only.
- Not verified: whether Travelpayouts reports can attribute a sale to a GlobeVoy page.

Preview: `node tests/frontend/white-label-preview.cjs`. Tests: `tests/frontend/white-label*.test.cjs`.
