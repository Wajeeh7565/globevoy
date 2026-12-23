# GV-WL-001: White Label flight and hotel searches

Adds "Search other flights and hotels" to the three recommendations, Explore More cards, live
price checks (opened when a check fails) and booking options. Links are filled in with the
airports, dates, travellers and rooms. No API is called and no price is shown.

| Partner | Used for | Link |
|---|---|---|
| Travelpayouts White Label | flights | `flights.globevoy.com/?flightSearch=YYZ1405LIS1905YYZ2&currency=CAD` |
| Nuitée White Label | hotels, one search per stop | `globevoy.nuitee.link/hotels?placeId=…&checkin=…&checkout=…&occupancies=…` |
| Agoda | hotel comparison | GlobeVoy's existing partner id |

## Switches

They are attributes on the `white-label.js` tag in `results.html` and `booking.html`:

- `data-hotels="true"`: on.
- `data-flights="false"`: off until `flights.globevoy.com` (CNAME `whitelabel.travelpayouts.com`)
  answers over HTTPS with a valid certificate. Until then every flight link would fail.

Changing a page also needs its new hash in `ops/frontend/page-layout.json`.

## Rules

- The whole trip is one flight search for up to five connected flights. A train leg or a change
  of airport breaks the search, so only the separate flights are offered.
- No flight link for more than nine travellers, or dates more than 330 days ahead.
- No hotel link when children's ages or the room split are unknown.
- The booking page keeps the exact flight and the chosen hotel first; searches come second.
- `white-label-cities.js` maps 500 cities to Google place and Agoda ids, checked by distance.
  Dalat and Hoi An have no safe Google match and use Agoda only.
- Not verified: whether Travelpayouts reports can attribute a sale to a GlobeVoy page.

Preview: `node tests/frontend/white-label-preview.cjs`. Tests: `tests/frontend/white-label*.test.cjs`.
