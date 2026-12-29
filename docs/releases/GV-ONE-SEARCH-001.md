# GV-ONE-SEARCH-001 · One visit is one search

Status: prepared and tested, **not deployed**. Website files only. The backend, the Trip Bank, its checker and every setting stay as they are.

## What was wrong

**1. A search that finds nothing asked the server three times.** When no route fits the budget at all, `generated-tour.js` answers before the pool step, so its `noTrip` answer has no `poolMode` marker. `findTripsCore` read a missing marker as "older server" and asked again for the two other options. Those requests can only repeat the answer. They use no supplier request, because there is no trip to check, but the visitor waits longer and one empty page counts as three in the logs and the alarm.

**2. Any opening of a results address was a full paid search.** `results.js` starts the live search as soon as the page loads. The address holds the whole search, so when it is opened a second time by something else, that copy runs the page in a browser of its own, gets a new visitor ID and pays for the same trips again. Offline, one visit from the homepage form makes one page and one visitor ID; the same address in a second browser made a second full search.

The copies are opened by **Google-Read-Aloud**, Google's text-to-speech service. The website access log shows it opening the same address from Google's network about a second after the visitor's phone, every time. Google's [description](https://developers.google.com/search/docs/crawling-indexing/read-aloud-user-agent) matches: a visitor's own page visit triggers it, it renders the page without the visitor's cookies, and robots.txt does not stop it.

Google offers a tag, `<meta name="google" content="nopagereadaloud">`. It is not used here: Google still opens the page to read the tag, and the page could no longer be read aloud for people who need that. Waiting for a tap stops the cost for this service and for any other one.

## What changes

| File | Change |
| --- | --- |
| `frontend/scripts/trip-search.js` | A `noTrip` answer is final with or without the marker. `startSearch()` and `searchStarted()` remember, in this tab only, that the visitor started a search |
| `frontend/scripts/home.js` | The homepage form calls `startSearch()` |
| `frontend/scripts/results.js` | Without a started search the page shows the search and one button, **Find my trips**, and asks for nothing until it is used |

The tab keeps `globevoy.search.started.v1 = 1` in session storage. It holds nothing about the visitor or the search and is gone when the tab closes.

What visitors see: a search from the homepage, "Show other trips", "Search again" and a suggested budget work as before. A results address opened from a shared link, a bookmark or in a new tab needs one tap. Saved trips open as before.

**The button.** "Find my trips" is a link that acts on the page, so Space did nothing. It now says it is a button to screen readers, and Space, Enter, click and tap each press it once. The look is unchanged.

**Browsers that cannot store anything** (blocked or full storage). The mark cannot be kept there, so without more a search from the homepage would also wait for a tap. When a test write fails, the page starts by itself only if it was opened by a link or form on this website. Reload, back, forward and shared links wait for a tap, because the trips could not be kept either and each would be a new paid search. Google's copy can store, so this never starts a search for it.

**Read Aloud.** On a results address Google's service now reads the short "ready" page, not the trips. All other pages are read as before, and so is everything for a screen reader or a read-aloud function that works in the visitor's own page. No visitor or service is blocked.

The fallback for an older server that returns one option at a time stays, and has its own test.

## Checks

- `tests/frontend/trip-search.test.cjs`: one request when nothing fits, guest and member; the older server is still asked for the other options; the started mark stays in its tab.
- `tests/frontend/one-search-browser.test.cjs` (browser group): real pages on a phone and a computer size. All parts failed before the change. It also covers Space and Enter, double click and double tap, a new tab, full or blocked storage, and reload, back and forward after an empty result.
- `tests/frontend/shuffle-recovery-browser.test.cjs`: reload, back and forward show the same trips without a new search, for guests and members, and a reload with nearly full storage starts none.
- Older browser tests that open the results address directly now set the started mark first, as a visitor from the homepage has it. No assertion changed.

## Release and rollback

Publish only the three website files above through the manual website release. No page, setting or backend change is needed: browsers recheck these scripts on every visit. To roll back, publish the previous three files. After release, compare paired searches (same search, two visitor IDs, seconds apart) with the days before.
