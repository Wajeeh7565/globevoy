# GV-TRIP-BANK-AIRPORT-001 · The checker asks for the same airport as the customer's search

Status: prepared and tested offline, **not deployed**. Backend only. Separate from the website release and from the 200-city work.

## What was wrong

A trip shown to a customer carries the airport from `routing/airport-corrections.js`. For Buenos Aires that is Ezeiza (EZE), the international airport. The trip bank plans with the city code (BUE), and its checker turned that code into an airport with the provider's own table, which says Aeroparque (AEP), mostly domestic and regional. So the checker asked for flights customers are never offered, and a "no flight" was remembered for 36 hours and pushed Buenos Aires trips down.

The customer's own search, the live price check, the fare calendar and the booking link all used Ezeiza already. Only the checker was different.

## What changes

| File | Change |
| --- | --- |
| `trip-bank/airports.js` (new) | City code to airport through the existing correction list and city registry. No list of its own |
| `trip-bank/supplier-checks.js` | The checker asks for that airport, in both directions |
| `trip-bank/memory.js` | Where the correction changes the airport, answers are filed under city and airport. Answers saved for Aeroparque are no longer found |

What stays: a named airport (AEP) stays itself, domestic and regional choices stay, `ROUTE_AIRPORT_CORRECTIONS=off` gives the old behaviour, answers still expire after 36 hours, and there is no extra supplier request. All other cities keep the same request and the same row names, so their saved trips stay in use.

## Read-only comparison of all eligible cities (413, production settings)

| City | In the 61 | Checker before | Customer, live check, calendar, booking link | Checker after |
| --- | --- | --- | --- | --- |
| Buenos Aires | yes | AEP | EZE | EZE |
| Milan | no | BGY | MXP | MXP |
| Rome | no | CIA | FCO | FCO |
| Tenerife | no | TFN | TFS | TFS |
| Bucharest | no | BBU | OTP | OTP |
| Detroit | no | DET | DTW | DTW |
| Orlando | no | ORL | MCO | MCO |

7 of 413 differed before, none after. Only Buenos Aires has an effect today. The other six matter when more cities join the bank. No correction was added or changed.

## Checks

`tests/backend/trip-bank-airports.test.cjs`, with made-up supplier answers: the request in both directions, a named airport, the switch, an old Aeroparque answer that must not be used, and a whole checker run. All five fail on the code before this change. In that test an old "no flight" lowered the trip's expected chance from 0.54 to 0.02; this is a made-up case, not a live result. The backend, provider, performance, syntax and repository groups pass.

## Release

The website function and the checker run the same package. Both must be updated, the website function first.

1. Save the running code as a version (`aws lambda publish-version`) and note the checker's current code object: together they are the rollback.
2. Build with `ops/release/package-backend.cjs --output gv-trip-bank-airport-001 --enable-production-accounts --schedule-stats <data/globevoy-derived-schedules-v2.json from the running package>`. Compare it with the running package file by file: only the three files above may differ.
3. Between two checker runs, update `globevoy-recommendations` with the revision read just before, wait for `Successful`, compare the hash, make one search.
4. Update the checker's stack with the same package and unchanged parameters.
5. After the next run read `node ops/trip-bank/brake.cjs status` and the run's log line: no refusal, no alarm.

No setting, schedule, limit or table changes.

## Rollback

Put the saved version's package back on the website function, and the previous code object on the checker's stack. Nothing has to be cleaned: the old code does not find the rows filed under the airport, and they expire. In an emergency use the bank's emergency stop in GV-TRIP-BANK-PROD-002.md.
