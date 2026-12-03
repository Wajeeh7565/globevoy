# GV-PRICE-BASIS: what a price covers, and the party total for the trip

**Status:** offline module only. It is used by the new discovery sources (SerpApi Explore and Deals, Ignav calendars) and by the benchmark. Production pricing (`traveller-pricing.js`, verification) is unchanged.

## Module
The module is `backend/services/domain/pricing/price-basis.js`.
- `toPartyTotal(quote, query, { nights })` returns the party's total in USD, a low–high range, the confidence, any unknowns and `verified`.
- `tripTotal(components)` sums normalised components and rejects duplicates and raw quotes.

## Quote fields
| Field | Values |
|---|---|
| `people` (flights, ground) | `per-passenger`, `party-total`, `unknown` |
| `unit` (stays) | `per-room`, `per-bed` (hostels), `per-property`, `party-total`, `unknown` |
| `time` (stays) | `per-night`, `total-stay`, `unknown` |
| `taxes`, `fees` | `included`, `excluded` (+ `taxesAmount` / `feesAmount` on the same basis), `unknown` |
| `currency`, `fx` | ISO code; `fx` (USD per unit) is required unless USD. It is never assumed. |
| `coverage` | `{ passengers, rooms, beds, nights }` the supplier priced |
| `confidence` | `live-verified`, `cached`, `estimated` |

## Rules
- **Party sizes:** passengers, rooms and fare units come from `traveller-pricing.normalizeParty`:
  - two adults per room, three guests per room;
  - children take a seat;
  - an infant adds 10% of a fare as an estimate.
- **Hostel beds:** beds = adults + children; infants share.
- **No double counting:** a party total is never multiplied again.
  - Results are stamped, and normalising twice returns the same object.
  - `tripTotal` refuses duplicates (the same id or the same object) and raw quotes.
- **Mismatched totals:** a total priced for a different party or number of nights is rejected, not rescaled.
- **Unknowns are never verified:**
  - An unknown people, unit or time basis gives a range: the low end treats the price as a total, the high end applies the multiplier. The planning figure is the high end.
  - Unknown taxes or fees, an excluded amount that is not stated, and the infant allowance are listed in `unknowns`.
  - `verified` is true only for a `live-verified` quote with no unknowns.
  - A trip is verified only if every component is.
- **SerpApi prices:**
  - Explore prices are round-trip party totals, `estimated`.
  - The Deals basis is undocumented, so it is `unknown`: for a family of five the range is 1× to 4.1×.
  - Neither is ever verified.

## Tests
`tests/backend/price-basis.test.cjs` (10) covers:
- **Travellers:** solo, couple, family (2 adults, 2 children, 1 infant) and group (6 adults).
- **Stays:** hotels priced per room-night, per total stay and per property; hostels priced per bed.
- **Guards:** the party and night mismatches, the idempotency and duplicate checks, and unknowns.
- **Confidence, currency and ground transfers.**
- **SerpApi:** Explore and Deals prices.
