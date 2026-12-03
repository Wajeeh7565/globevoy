# GV-PROVIDER-IMPLEMENTATION-PLAN: implementation sequence for approval

3 December 2026. The provider research phase is closed: the last live request was the approved Google Flights Deals request, and no further live request is planned. This plan turns the hybrid architecture into engineering tasks. Sources:
- architecture: `docs/GV-PROVIDER-HYBRID-DESIGN.md`;
- evidence: `docs/GV-PROVIDER-SERPAPI.md`;
- V2 task ids (GV-REC-V2-0xx): `docs/recs-v2/GV_REC_V2_STRATEGY.md` on `gv-rec-week1`.

**This plan implements the 2 December Final Recommendation System Proposal** (`GV_REC_V2_STRATEGY.md`) unchanged, and adds the provider work around it:
- the V2 planner (V2-012);
- joint itinerary optimisation;
- Ignav calendars (V2-010) and price calibration (V2-011);
- the verification planner (V2-013);
- Bradley–Terry value learning (V2-025).

**Principle: supplier correspondence never blocks engineering.** Every adapter is built and tested against documented response shapes and **synthetic fixtures** (never raw supplier responses). Every new behaviour ships **behind a flag that is off**. What a supplier answer gates is only the step that switches a provider's data on in production: showing it, storing it, planning with it, or training on it.

Nothing in this plan has been started. Each item needs owner approval to begin. Production deployment, flag changes and spending caps each need their own approval. No subscription is needed for any "Now" item.

## Dependency key

| Code | Meaning |
|---|---|
| **Now** | Can start immediately: code, offline tests, harness runs, our own or permitted data only |
| **Owner** | Needs an owner decision or approval only (rollout, a flag, a production cap) |
| **Supplier** | Needs a written answer from a supplier before production use; building and testing can still proceed |
| **Data** | Needs data we don't have yet (enough traffic, labels or calendar history) |

## Workstreams

### W1. Week 1 recommendation improvements (separate branch, ready)

Branch `gv-rec-week1` (f20a9ab) is kept apart from this branch. Everything is built and tested. What's left is a controlled rollout, one flag at a time, each step with owner approval.

| # | Task | Dependency | Acceptance criteria |
|---|---|---|---|
| 1.1 | Deploy `gv-rec-week1` with every flag off | Owner | Production behaviour identical (tests and the offline base run); no errors in 24 h |
| 1.2 | `FARE_MAP_DEDUPE_ROUTES=on` | Owner | 0 pages with a duplicate route; requests per search not higher |
| 1.3 | `FARE_MAP_STABLE_RESULTS=on` | Owner | Same inputs on the same day give the same trips (Jaccard ≥ 0.8) |
| 1.4 | `FARE_MAP_LAYOVER_RULE=on` | Owner | No shown connection of 4–24 h; stopovers only in `summary.stopoverOpportunities`; direct chosen when within 15% |
| 1.5 | `FARE_MAP_SHORT_TRIPS=on` | Owner | Non-empty pages at C$1,000–1,200 rise as in the offline run; 0 budget violations |
| 1.6 | `FARE_MAP_MEMBER_FILL=initial` | Owner | Signed-in distinct trips ≥ 1.5 average; requests ≤ 20 per search |

### W2. API quota protection (first, because it guards every paid provider)

| # | Task | Dependency | Acceptance criteria |
|---|---|---|---|
| 2.1 | Configure the existing Ignav spending cap and purpose caps in production | Owner | Ledger provisioned; fingerprint matches; a test stop row stops calls |
| 2.2 | Generalise `ignav-quota.js` into `providers/shared/provider-quota.js` (prefix per provider; Ignav keys, behaviour and fingerprint unchanged) | **Now** | Every existing Ignav quota test passes unchanged; new tests for a second provider |
| 2.3 | SerpApi caps: period, day, hour, per search; purpose caps (explore, deals, flights, hotels, omio); `SERPAPISTOP#` kill switch; warnings at 50, 80 and 95% | **Now** | Unit tests: cap reached → feature off, search continues on today's path; malformed configuration fails closed |
| 2.4 | Daily reconciliation script against SerpApi's account usage (ops tool, read-only) | **Now** (runs once a key is configured) | Reports the difference between our count and SerpApi's; alerts above 5% |

### W3. SerpApi Explore integration (and Deals)

| # | Task | Dependency | Acceptance criteria |
|---|---|---|---|
| 3.1 | SerpApi client: key from Secrets Manager, canonical parameters (maximise SerpApi's free one-hour cache), request coalescing, 5 s timeout, circuit breaker, quota guard (2.3) | **Now** | Unit tests with synthetic responses; no key in logs; error → empty result, never a failed search |
| 3.2 | Explore adapter: normalise to `{destination, airport, dates, nights, price, unit: 'party-total', stops, duration, source: 'serpapi-explore'}`; airport dedupe (FLL case); entry-eligibility filter | **Now** | Synthetic fixtures based on the documented schema and the field list we measured; party-total unit enforced; the Russia/Belarus and FLL cases covered |
| 3.3 | `domain/discovery/explore-candidate-source.js`, same contract as `opportunity-candidate-source.js`; region pruning by budget (stored fare-map floors) | **Now** | Offline harness: C$700 from Toronto requests only reachable regions; candidates merge without duplicates |
| 3.4 | `providerPlan(search, state)`: a pure function choosing providers by origin, budget, party, trip length, quota and health | **Now** | Table-driven tests; the plan is logged with each search |
| 3.5 | Deals adapter and candidate source: supplementary worldwide candidates (same pipeline as Explore) plus "Surprise me"; `average_price` and `discount_percentage` kept as Google-reported metadata, never used for ranking or shown as savings | **Now** (fields measured on 3 December) | Synthetic fixtures with the 17 measured fields; candidates ranked on total trip value within budget; layover and eligibility filters applied; a test proves the discount does not change ranking |
| 3.6 | Shadow mode in production for Toronto: Explore and Deals called, counts and Ignav pass rates logged, nothing shown or stored | Owner + Supplier (SerpApi: planning use) | More distinct verifiable destinations per search; p95 unchanged; within caps |
| 3.7 | Live candidates (shown after Ignav verification) | Owner + Supplier | Shadow targets met for 2 weeks; 0 budget violations |

### W4. Flexible-date optimisation

| # | Task | Dependency | Acceptance criteria |
|---|---|---|---|
| 4.1 | Single-city date × nights search: for each candidate, choose the start date and nights jointly from fare-map date rows (and Explore dates when on) | **Now** | Offline harness: same or better value at equal budget; 0 violations |
| 4.2 | GV-REC-V2-010 Ignav calendar collector, Toronto first (storage permitted in writing), within the calendar purpose cap | **Now** (code); Owner (schedule and cap) | Matrix built per origin; ≤ calendar cap; live checks never starved |
| 4.3 | GV-REC-V2-011 calibration: calendar and Explore priors vs live Ignav, per source | **Now** (uses verification traffic already happening) | Per-source ratio with interval; `flight-price-memory.js` has a `source` field |
| 4.4 | GV-REC-V2-024 five Canadian origins in the calendar | Owner (cost) | Same as 4.2 per origin |

### W5. Hotel and hostel recommendations

| # | Task | Dependency | Acceptance criteria |
|---|---|---|---|
| 5.1 | Switch `PRICE_INDEX_STORAGE` and `PRICE_INDEX_PLANNING` off | Owner (urgent; Nuitée's written answer) | No Price Index read or write in production logs |
| 5.2 | Permitted hotel prior (GV-REC-V2-020): own regional figures, Inside Airbnb levels (CC BY 4.0, attributed), Eurostat seasonality, Ignav seasonality, ranges not points | **Now** | Covers every registry city; never reads Nuitée prices or the Price Index (test) |
| 5.3 | `nuitee-live-stays.js` `stayStyle`: hotel (default); hostel private room (types 203/264, rating floor, classifier-confirmed private); dorm only for one adult who chose it | **Now** (code); Owner (enable) | Classifier tests; never a shared room for 2+ travellers; flag off by default |
| 5.4 | Fees paid at the property added in any currency (converted), not only CAD | **Now** | Unit tests for EUR, MXN and JPY fees; trip total includes them |
| 5.5 | Stay-reference interface for Booking.com, Expedia and Google Hotels: room level, `unit` field (per room, per bed, party), taxes separated | **Now** (documented shapes, synthetic fixtures) | Per-bed hostel prices normalised correctly (the Trial B audit cases as synthetic tests) |
| 5.6 | Labelled fallback stay with an Agoda or Stay22 link | Supplier + Trial B2 | Never counted as "verified"; shown only with label |

### W6. Joint single-city and multi-city optimisation

| # | Task | Dependency | Acceptance criteria |
|---|---|---|---|
| 6.1 | A `unit` and `source` on every price quote, with normalisation to party total before planning | **Now** | Planner refuses a quote without a unit (test) |
| 6.2 | GV-REC-V2-012 DP planner prototype, offline: (city, day) states; transitions with a `mode` field (flight now, ground later); concave stays with tiers; dominance pruning; chance constraint; MMR diversity | **Now** | Harness: at least V1's value at equal budget; under 3 s at p95 offline |
| 6.3 | GV-REC-V2-014 harness, V1 vs V2 on identical scenarios | **Now** | Metrics: distinct trips, empty pages, budget violations, requests, latency |
| 6.4 | GV-REC-V2-013 verification planner: p(pass) per source × value per send | **Now** (needs 4.3) | Fewer failed sends per shown trip in the harness |
| 6.5 | GV-REC-V2-021 intentional stopovers as DP transitions | **Now** | Stopovers priced with a hotel night and the whole budget; same-ticket rule respected |
| 6.6 | GV-REC-V2-022 progressive delivery | Owner (labelled-estimate decision) | First card in 4 s or less |
| 6.7 | GV-REC-V2-023 shadow V2 in production | Owner | Logs compared for 2 weeks before any exposure |

### W7. ML recommendation ranking

| # | Task | Dependency | Acceptance criteria |
|---|---|---|---|
| 7.1 | Provenance and permission tags on every stored feature: source, permission status (confirmed, unconfirmed, prohibited) | **Now** | A training job refuses unconfirmed or prohibited features (test); Nuitée never present |
| 7.2 | GV-REC-V2-015 analytics v2: impressions, positions, outbound clicks, consent flag, internal-traffic flag | **Now** (code); Owner (release) | Events only with consent; no personal data in URLs |
| 7.3 | GV-REC-V2-025 founder pairwise labelling tool; fit city value weights | **Now** | About 300 labels; weights used by 6.2 |
| 7.4 | Hidden-gem score: value for money × (1 − popularity), registry and own analytics | **Now** (offline) | Diversity metric up in the harness without lower value |
| 7.5 | GV-REC-V2-030 bandits and learning-to-rank | Data (the strategy's minimum traffic) | Starts only once the minimums are met |

### W8. Multimodal transport with Omio (V2)

| # | Task | Dependency | Acceptance criteria |
|---|---|---|---|
| 8.1 | Ground-leg interface in the planner: `mode` train, bus or ferry, synthetic legs | **Now** (part of 6.2) | DP chooses a train when cheaper or faster at equal value (synthetic scenarios) |
| 8.2 | Omio adapter against the documented schema: modes, duration, operator, price as party total, `booking_link` | **Now** (synthetic fixtures) | Normalises to the same quote type as flights (`unit`, `source`) |
| 8.3 | Registry city → Omio place id mapping for the European cities in the registry | **Now** (manual, from public omio.com search links; no API calls) | Mapping file with source notes; covers the top 50 European city pairs |
| 8.4 | Omio live evaluation (`--only omio`, 3 requests) | Owner + Supplier (evaluation permission) | Price semantics and coverage measured |
| 8.5 | Omio in production via its official affiliate or partner route | Supplier | Links and data within the programme's terms |

## Owner priority order after checkpoint 1 (3 December 2026)

Checkpoint 1 (`docs/recs-v2/GV_REC_CHECKPOINT_1.md` on `gv-rec-week1`) covers W1 and the Ignav spending cap (2.1). After it, work proceeds in this order, one branch per item, each measured against the acceptance criteria above:

| Priority | Work | Plan items |
|---|---|---|
| 1 | Shared provider spending guard | 2.2–2.4 |
| 2 | Price-basis normalisation (party, room, bed) | 6.1, 5.5 (unit handling) |
| 3 | SerpApi Explore and Flights Deals adapters | 3.1–3.5 |
| 4 | Ignav calendar collector | 4.2–4.3 (V2-010, V2-011) |
| 5 | Hotel and hostel improvements | 5.2–5.4 |
| 6 | V2 joint optimisation planner | 4.1, 6.2–6.5 (V2-012–014, V2-021) |
| 7 | Bradley–Terry ML recommendation ranking | 7.1–7.4 (V2-025) |

No further live provider testing or subscription purchase is part of this sequence. The 2 December proposal stays the design authority for items 4, 6 and 7.

## Sequence

| Sprint (2 weeks) | Work | Can start without supplier answers? |
|---|---|---|
| **1** | 5.1 Price Index off; 2.1 Ignav cap; 1.1–1.3 rollout; 2.2–2.3 quota guard; 6.1 units on quotes | Yes (owner approvals only) |
| **2** | 1.4–1.6 rollout; 3.1–3.4 SerpApi client, Explore adapter, candidate source, `providerPlan`; 5.3–5.4 hostel style and fees; 7.1 provenance tags | Yes |
| **3** | 4.1–4.3 flexible dates, calendar collector, calibration; 5.2 hotel prior; 6.2–6.3 DP prototype and harness; 3.5 Deals adapter | Yes |
| **4** | 6.4–6.5 verification planner, stopovers; 5.5 stay-reference interface; 8.1–8.3 Omio interface, adapter, mapping; 7.2–7.4 analytics, labels, hidden gems | Yes |
| **5+** | 3.6–3.7 Explore shadow then live; 6.6–6.7 progressive delivery and V2 shadow; 5.6 fallback stays; 8.4–8.5 Omio live; 7.5 bandits | No: each waits on its Owner, Supplier or Data gate |

Everything in sprints 1–4 proceeds without a supplier response. Supplier answers only affect the switches in sprint 5 onward.

## Overall acceptance criteria (all launches)

- 0 budget violations in the harness and in shadow logs.
- p95 search latency not worse than today's (about 16 s); V2 target: first card in 4 s or less.
- Paid requests within the configured caps; a cap or stop row turns a feature off without failing the search.
- No supplier data stored, shown or used in planning or training beyond what section 15 of the hybrid design marks as confirmed.
- No raw supplier response or credential in the repository; tests use synthetic fixtures only.
- Every new behaviour behind a flag, off by default; the flags-off production run is identical to today.

## Approvals requested

1. This sequence, and starting sprints 1–2.
2. Week 1 rollout (W1) one flag at a time.
3. Switching the Price Index flags off (5.1) and configuring the Ignav cap (2.1).
4. Sending the permission questions in parallel (they gate only sprint 5+).
