# GlobeVoy worldwide expansion

The separately versioned registry and schedule packages extend the V56.1-R3 and GV-DI-500-I1 contracts. The frozen C2 release and all 1,000 base identities are preserved.

## Schedule collection

| Scenario | Monthly price | FIDS airports | Airport-weeks | Historical route calls | Planned HTTP / units | Ceiling HTTP / units |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RapidAPI Pro | US$8 | 84 | 144 | 60 | 2,078 / 4,392 | 2,382 / 5,000 |
| API.Market Pro 2 | US$15 | 349 | 432 | 144 | 6,194 / 12,960 | 7,214 / 15,000 |
| Direct Starter comparison | US$19 | 655 | 1,152 | 336 | 16,466 / 34,272 | 19,330 / 40,000 |

The six-month comparisons use January to June 2027, 12-hour FIDS and 12 recurring international anchors across six continents. Larger plans add regional hubs and opportunities to observe return and onward schedules. They retain the same representative-week limitations. Historical discovery adds 60, 94 and 2 distinct airports respectively. These trailing-week route observations carry no future timetable, seasonality, ticket, seat or fare evidence. Travelpayouts and SerpApi can discover complementary markets. The registry remains eligible independently of schedule coverage, and frequency carries no price inference. [Pricing and units](https://aerodatabox.com/pricing) · [Endpoint contract](https://doc.aerodatabox.com/docs/openapi-apimarket-v1.json)

Use the current US$8 plan. API.Market 24-hour authentication and endpoints are supported for accounts that permit them. This campaign runs on the existing US$8 plan, within 1,882 HTTP requests and 4,000 units, with overages disabled. The other plans are comparisons. Confirm actual billing windows, endpoint units, bandwidth, rate limits and date coverage in the account before any collection. The six-month window needs a later cycle if June exceeds the account horizon. [RapidAPI listing](https://rapidapi.com/aedbx-aedbx/api/aerodatabox/pricing) · [API.Market account usage](https://docs.api.market/api.market-usage-api-documentation)

The collection CLI under ops/global-expansion/collect.cjs defaults to dry run. Specify units, start month, month count, and optionally a past route-statistics date. With approved Stage 1 reuse, the five-month US$8 plan saves five YYZ and LIS airport-weeks and expects 1,672 HTTP / 3,580 units. Approve the lower 1,882 HTTP / 4,000 unit target using caps.maxRequests and caps.maxUnits in the approval record when the current balance supports it. Pinned Stage 1 keeps 321 existing routes where eligible. Any overlapping airport-month is taken once. API.Market or RapidAPI credentials stay in their respective environment variables.

The CLI requires a matching owner approval with the current account entitlements, retention rights, plan hash and either pilot or pilot-and-full scope. The pilot performs two free-tier feed probes and 84 FIDS sends / 168 units for ADD, SIN, LHR, YYZ, SYD and GRU. Retries are inside a 170 HTTP / 336 unit pilot ceiling. Automatic continuation requires a validated pilot and explicit pilot-and-full approval. The collector paces starts and checkpoints reservations before every send. To resume, refresh the account balance after the last send against the same account and billing cycle, or reuse a still-current snapshot with charges since that snapshot deducted. The lower of the account balance and the unspent approval ceiling limits the run. The collector requires enough balance for the pending requests and retains retry headroom only within those limits. The receipt binds the original approval, expiry and balance snapshot.

An optional route-statistics request with an HTTP 502 is charged once and recorded as a gap. Unaffected jobs can continue. HTTP 401, 403 and 429 stop route collection. A lost response retains the charged reservation and requires reconciliation before any resume. Keep the ledger and receipt together. Derive a V56-compatible v2 schedule index before capture expiry and purge raw captures within seven days. [Retention and derived-data terms](https://aerodatabox.com/terms)

## Registry and SerpApi

The registry preview exposes 85 dormant identities separately. The provider-validation command generates a deduplicated, prerequisite-ordered batch for 46 air-compatible candidates. The other 39 require dated, independently priced transport in both directions, bound to the actual airport and verified visitor-base property. Sheki additionally needs a validated gateway. Fourteen disputed markets remain unresolved and 40 lodging snapshots remain withheld. The reviewed adjudications are recorded separately from active provider keys.

SerpApi uses the existing Explore and Deals adapters. The nine-send pilot is restricted to the explicitly selected private team Explore lane, with a non-expiring campaign counter inside the persistent quota transaction. Public SerpApi serving remains a launch objective after live value and serving safeguards are accepted. Plan input includes the physical origin, requested dates and stay length. Optional requests run alongside V2 reads, with exact incumbent fares taking priority over estimated duplicates. The existing 20-send Ignav and Nuitée verification limit remains independent. Prior Explore calls took 2.6–6.5 seconds. Measure on-time incremental value before widening use. Provider responses stay transient, and all displayed prices still require R3 positive offer evidence. [SerpApi account API](https://serpapi.com/account-api) · [Terms](https://serpapi.com/legal)

## Shared receiving contract

The Session 1 portfolio and expansion share the canonical catalogue adapter and validated schedule index. Team shadow reports evidence without affecting serving. Dormant expansion rows stay outside canonical indexes. The public portfolio requires exact flight and stay offers and uses persistent provider quota admission.

## Receiving order

Keep V56.1-R3 and I1 delivery independent. Validate the collector against the approved account, replay derived schedules with the V56 adapter, then validate the air candidates and narrow Explore pilot. The visitor-base path needs a contracted transfer quote source and priced-transfer serving and verification. Public activation requires the separate combined replay and owner approval.
