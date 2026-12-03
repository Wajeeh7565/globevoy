# GV-REC-V2-011 and V2-020: price calibration, hotel prior and accommodation planning

**Status:** offline foundations for the V2 planner. Nothing in the current engine reads them, no flag changes, and no data is collected beyond what flight price memory already records when it is on. Live verification is unchanged: every price shown as confirmed is still checked live (Ignav, Nuitée).

## V2-011: calibration (`backend/services/domain/calibration/price-calibration.js`)
- **Input:** live-checked legs from verification traffic that already happens: `{source, route, bucket, planUsd, liveUsd, at}`.
- **Sources kept apart:** `travelpayouts-cached`, `ignav-calendar`, `serpapi-explore`, `serpapi-deals`. Each has its own bias, so they are never pooled.
- **Model:** log(live / plan) per source, then per bucket (leg type × cached/estimated date × distance band), then per route.
  - A route's mean and spread shrink to its bucket, and a bucket's to its source, with 8 pseudo-observations. A route with 2 observations leans on its bucket; one with 40 speaks for itself.
  - The source level keeps its own mean. An earlier draft shrank it toward 1.0, which turned 30 observations at 1.53× into 1.40×, an understatement of live prices. Only its spread is blended with a wide default (0.35).
  - Observations decay with a 21-day half-life.
  - Fewer than 20 observations for a source: **not calibrated**. `predict` returns null and the caller plans as today.
- **Output:** a lognormal per leg (`p10`, `p50`, `p90`, `mu`, `sd`).
- **Chance constraint:**
  - `probabilityWithin(components, limit)` gives P(trip total ≤ limit) for flights, hotels and fixed amounts, using Fenton–Wilkinson.
  - `quantileOfSum(components, α)` gives the planning figure at confidence α.
  - Against Monte Carlo, Fenton–Wilkinson gave 0.725 where the true value was 0.763. It errs on the safe side (it understates P).
- **Refused:** any observation whose source names Nuitée, LiteAPI or the Price Index.

**Flight price memory (`flight-price-memory.js`):**
- Each observation now records `source`, the planning source of the leg.
- Cached-fare observations keep their old identity and key, so the deploy creates no duplicates.
- Calendar and discovery observations get a distinct identity and are **excluded** from the cached-fare ratio that `FARE_MAP_FLIGHT_CALIBRATION=on` uses. That mode's behaviour for cached fares is unchanged.
- `readObservations(options, days)` reads them all for the report (Query only).

**Report:** `node ops/calibration/calibration-report.cjs [--file obs.jsonl | --days 14]`.
- Prints live/plan and the 80% interval per source.
- Writes `.cache/calibration/report-<date>.json`.
- Read-only.
- Not run against production in this change.

## V2-020: hotel prior (`backend/services/domain/pricing/hotel-prior.js`)
An expected nightly price **distribution** per city × month × tier.

**Tiers:**

| Tier | Factor vs standard | Priced |
|---|---|---|
| hostel-bed | 0.35 | per bed |
| budget | 0.75 | per room |
| standard (3★ double) | 1 | per room |
| comfort | 1.45 | per room |

The factors are GlobeVoy's own judgement until permitted data replaces them.

**Evidence order:**
1. The tier's own row in a permitted statistics table, at city, then country, then region level.
2. Otherwise, a standard row at those levels × the tier factor (spread +0.1).
3. Otherwise, GlobeVoy's own regional planning constants (`global-route-graph` nightlyUsd), with a wide spread (0.40).

So every tier of a city comes from the same evidence. An earlier draft mixed a table standard with an own-constant comfort, and that made comfort cheaper than standard.

**Table rows:**
- Each row must name `source` and `license`. The intended inputs are GlobeVoy's own figures, Inside Airbnb (CC BY 4.0) and Eurostat.
- Rows from Nuitée, LiteAPI or the Price Index are refused. A month-specific row beats an all-year row.
- **No table is shipped.** Collecting one needs its own approval and a licence check.

**Seasonality (proxy):** `flightSeasonality(matrix, city, origins)` builds an index from the Ignav calendar.
- It takes the month median of inbound fares against the year's median, damped by half and kept within 0.85–1.25.
- It applies only to all-year figures, and it widens the spread.
- It needs at least 3 months of coverage.
- This is an assumption: flight and hotel seasonality move together in most markets, but not exactly.

**`priorProvider`:** plugs the prior into `accommodation-cost-map.quote()` as a planning provider.
- The result stays `bookable: false`, `availabilityVerified: false`, with `finalVerificationProvider: 'Nuitee'`.

## Accommodation planning (`backend/services/domain/pricing/accommodation-plan.js`)
`planStay({hotelPrior, city, month, nights, query, minTier, allowDorm, taxRate})` returns the options and the best one: the cheapest planning total that meets the minimum tier. Each option carries a lognormal distribution for the chance constraint.

**Rooms and occupancy:** from the existing traveller rules (`normalizeParty`).
- At most 2 adults per room, and 3 guests.
- With `GV_PROD_669D`, families are limited to 2 guests per room.

**Totals:** through `price-basis.toPartyTotal`, so per-room, per-bed and per-night prices are multiplied exactly once.

**Explicit assumptions** (each is listed on the option that uses it):
- A room for 3 or more guests costs 1.2× a double.
- A stay of 7 nights or more costs 0.93× per night.
- Taxes:
  - A tax-inclusive figure adds nothing.
  - A known rate is added.
  - Otherwise 12% is added and the option lists `taxes-estimated`.

**Dorm beds:**
- Offered only when asked for (`allowDorm`, `minTier: 'hostel-bed'`), and only for parties with no children or infants.
- Live verification covers hotels today, not dorm beds.

**Fixed in testing:** a missing tax rate (`null`) was read as 0% because `Number(null) >= 0` is true.

## Tests (`tests/backend/price-calibration.test.cjs`, 11)
- **Calibration:**
  - sources fitted apart, with ratios recovered;
  - no claim from 5 observations;
  - route-to-bucket shrinkage;
  - recency weighting;
  - restricted sources refused;
  - the chance constraint checked against Monte Carlo.
- **Flight memory:** the source is recorded, other sources stay out of the cached ratio, and `readObservations` returns everything.
- **Hotel prior:**
  - licence and restriction checks;
  - the evidence order;
  - derived tiers following month rows;
  - the own constant;
  - the seasonality index and its bounds.
- **Accommodation:**
  - rooms per the traveller rules;
  - the weekly rate;
  - taxes estimated vs known;
  - dorms only when asked, adults only, priced per bed;
  - the cost-map provider stays unverified.

## Remaining
- Run the report on production observations (read-only) once `FARE_MAP_FLIGHT_CALIBRATION=learn` has collected enough. Calibration needs 20 or more per source, which needs owner approval if the mode is off.
- Source a permitted hotel statistics table (Inside Airbnb or Eurostat), check its licence and load it under `backend/data` with its source and licence per row.
- Nuitée pass/fail outcomes without prices (strategy §6.4) only if Nuitée permits it in writing.
