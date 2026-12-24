# GV-WL-001: White Label flight and hotel searches

One booking flow. GlobeVoy's checklist is the main path and partner searches support it:

- Booking page: each flight has its own booking button and "Compare flights". The trip summary has
  one "Compare all flights", which searches the whole route, and one "Compare hotels", which opens
  a Nuitée and an Agoda search for every overnight stop. Hotels keep Nuitée first, then Agoda.
- "See booking options" asks the fare supplier for links. The button then says "Book on …" only for
  a link to that exact flight, and "Compare on …" for any other, because it may open a search page.
  A flight with no supplier link says "Find this flight" and opens a search.
- Recommendations and Explore More cards have no partner links, so each has one next step.
- A failed live price check, for any reason, offers the whole route on the flight search and every
  overnight stop's hotels. An expired search offers nothing.
- A successful check keeps "Continue to trip details" first, with the same searches in a closed
  "Compare other flights and hotels" section. They use the checked trip's real arrival days.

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
- No hotel link when children's ages or the room split are unknown. Known ages are filled in.
- A stop with no safe city match stays in the list and says its search can't be filled in.
- The booking page keeps the exact flight and the chosen hotel first; searches come second.
- Direct flight links (Ignav) pay no commission; the comparison searches can.
- The booking page carries one baggage notice, because Travelpayouts can label a paid bag "Baggage included".
- `white-label-cities.js` maps the 1,000-city registry and 21 newer cities to Google place and Agoda ids, checked by distance.
  Dalat and Hoi An have no safe Google match and use Agoda only.
- Not verified: whether Travelpayouts reports can attribute a sale to a GlobeVoy page.

Preview: `node tests/frontend/white-label-preview.cjs`. Tests: `tests/frontend/white-label*.test.cjs`.
