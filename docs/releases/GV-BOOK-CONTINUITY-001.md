# GV-BOOK-CONTINUITY-001: the chosen trip stays the chosen trip

Website only. Not deployed.

## What went wrong

A results card hands its trip to the trip page and the booking page through browser storage and the tab.

1. **Another trip appeared.** When storage filled up after trip A was chosen, trip B could not be written. Trip A stayed in session storage, and the pages took whatever was there without comparing it with the address. After a reload, and on the booking page, the visitor saw trip A.
2. **"We couldn't open this trip."** With storage full from the start or blocked, the tab copy was used once by the trip page. A reload and the booking page then had nothing. Guests got this on the trip page itself, because their ID changes on every page without storage.
3. **A trip saved in the account could open the wrong trip.** Its booking address has no snapshot, so the page accepted the last card looked at in the same tab. This one needs no storage problem.

## What changed

| File | Change |
|---|---|
| `trip-handoff.js` | A trip is shown only when its ID equals the one in the address. If storage could not keep it, it stays with the page's history entry (reload, Back) and the next click passes it on in the same tab. An account booking accepts only the trip with that account trip ID. |
| `trip-search.js` | The old trip is removed before the new one is written, with its ID. The tab copy names the guest it was made for. `savedTrip()` uses the same check. |
| `results.js` | Pressing the trip button hands the trip over again, so Back and pressing the same trip works. |
| `itinerary.js`, `booking-page.js` | The booking and back links pass the trip on. |

Design, addresses, sign-in, signed price checks and partner links are unchanged. With working storage nothing extra is kept. The trip is never put in the address, and the tab copy is cleared when the next page reads it. A member's trip is refused after signing out or in another account.

## Checks

`node --test tests/frontend/trip-continuity-browser.test.cjs` opens the real pages in Chromium with simulated suppliers: plain, guest and member trips; storage normal, full, blocked, half blocked, and filling up between two trips; desktop and mobile; reload, Back, keyboard, account trips, unknown trips and signing out. On the code before this change, 12 of the 19 cases fail.

## Limits

- With storage blocked, opening a trip in a **new** tab cannot carry it. The page then restores the stops, or says the trip could not be opened.
- The pages keep a copy of every trip looked at in local storage and never remove it, because a copy may be a trip the visitor saved. This is one way storage fills up. Cleaning it up is separate work.

## Rollback

Publish the previous versions of the five files. No data changes. Trips already chosen stay readable.
