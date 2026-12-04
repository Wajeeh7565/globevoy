# GV-REC-V2-V45: controlled live validation (4 December 2026)

**Release:** V45, `main` `edd9378`, published as Lambda version 45.
- CodeSha256 `MFUBfoojhFLSJMGrDM0iuCBd7jIS3e7g7Bh1zJ2SYak=`.
- Compared with V44 (version 44), only `v2-optimizer.js`, `verification-planner.js` and `launch-manifest.json` differ.
- Settings are unchanged: team V2 and the hybrid gate are on, SerpApi is off, calendar collection is off, and the verification budget is 20.

**Searches:**
- Three searches on the owner's account: Toronto, one adult, flexible dates, at C$1,500, C$2,500 and C$3,000.
- Run between 06:30 and 06:36 UTC, at least 2 minutes apart.
- Read with `ops/planner-v2/validation-report.cjs` and CloudWatch. The raw logs stay local in `.cache/`.

**Three searches are a check, not evidence of production readiness.**

## 1. Spend
| | Approved | Used |
|---|---|---|
| Ignav requests | 40 (US$0.08) | **22 (about US$0.044)**: 6, 10 and 6 |
| Nuitée requests | — | 17, with 0 timeouts |
| SerpApi | 0 | 0 |

## 2. What happened

### C$1,500 did not run V2
- **Cause:** a team search must send the signed-in token, and the browser sends it only after the one-time opt-in `?gvteam=v2` (`frontend/runtime/api-client.js`). The browser pane used for this validation had never opted in, so this search ran as an ordinary member search on the current engine.
- **Results:** Fort Lauderdale, Halifax and Kingston, all live checked and ok, 6 Ignav requests, 16.8 s.
- **Consequence:** it says nothing about FIX-3. The C$2,500 and C$3,000 searches were run with the opt-in.
- **Not repeated:** a V2 rerun of C$1,500 would be a fourth paid search and was not made (see section 6).

### C$2,500 and C$3,000 ran V2 (team mode on, prefetch model, main-edd9378)

| | C$2,500 | C$3,000 |
|---|---|---|
| V2 order (the first two are the V2 live slots) | MEX > BNA > PUJ > BOG > GUA > SJO | BOG > CUN > **FLL>SJU** > CHI > MEX > YWG |
| V2 slots | Mexico City ok, Nashville ok | Bogota ok, Cancun ok |
| Multi-city in V2 slots | 0 | 0 |
| Other checks (current engine) | Frankfurt>Yerevan: hotels over the protected budget; Lisbon>Antalya: date guard | **Lisbon>Cairo ok** (shown first) |
| Shown | Mexico City C$1,551, Nashville C$1,129 | Lisbon→Cairo C$2,155, Bogota C$1,577, Cancun C$2,059 |
| Calendar cells / cached fares / SerpApi | **0** / 6,581 / 0 | **0** / 6,581 / 0 |
| Total latency | 22.8 s | 14.1 s |
| Ignav / Nuitée | 10 / 8 | 6 / 6 |

## 3. Comparison with V44 and the FIX-3 offline replay

| Measure (C$2,500 + C$3,000) | V44 | V45 |
|---|---|---|
| Checks | 8 | 7 |
| ok | 4 | 5 |
| Time-limit outcomes | 2 | **0** |
| Verification stopped at the 22 s deadline | both searches | neither |
| Multi-city in V2 slots | 0 of 4 | 0 of 4 |
| Multi-city trips checked | 3 (1 ok) | 3 (1 ok) |
| Ignav requests | 18 | 16 |
| Nuitée requests (timed out) | 17 (1) | 14 (0) |
| Median total latency | 26.3 s | **18.5 s** |

**Effect by order position:**
- **C$2,500:** V44 and V45 checked the same trips in the same order, MEX > BNA > PUJ > BOG > GUA > SJO. No multi-city trip was among those chosen for checking.
- **C$3,000:** FIX-3 moved FLL>SJU from 6th to 3rd, which is still behind the two V2 slots.
- Cancun failed in V44 (hotels not all live) and passed in V45.

### Calendar effect against priority effect
The offline replay ran V2 on the V45 tree over the cached fare partitions with and without the calendar matrix. It was then repeated with the completion factor at 0.8, 0.9 and 1.0 (read-only: no provider calls).

| Replay | C$2,500 order | C$3,000 order |
|---|---|---|
| No calendar, 0.8 / 0.9 / 1.0 (all identical) | MEX > BNA > BOG > GUA > SJO > CUN | BOG > CUN > SJU > CHI > NYC > PVR |
| Calendar, 0.9 (FIX-3) | **LIS>MAD** > BNA > CUN > BOG > GUA > BCN | **BCN>LIS > LAS>MEX** > FLL > LIS>AGP>CMN |
| Calendar, 1.0 | **LIS>MAD** > BNA > CUN > … (same as 0.9) | **LIS>AGP>CMN** > FLL > LAS>MEX > BCN>LIS |
| Calendar, 0.8 | BCN > MEX > CHI > BOG > GUA > BNA (no multi-city) | BCN>LIS > FLL > LAS>MEX > LIS>AGP>CMN |

- **Without the calendar, the replay reproduces production.** MEX then BNA at C$2,500 and BOG then CUN at C$3,000 match the live orders. The completion factor changes nothing.
- **Production had no calendar cells.** The calendar job stores the matrix under the fare map's city code (`fare-calendar/YTO/matrix.json.gz`). The search form sends "Toronto (YYZ)", and the search used the bracketed airport as the key, so it read `YYZ` and found nothing.
- **Conclusion:** the missing multi-city slots are a **calendar effect** (no data), not a priority effect. The replay predicted Lisbon–Madrid and Barcelona–Lisbon only because it had the calendar.
- **Fix:** `fix/calendar-origin-key`. The search now uses the resolved city code first and the bracketed code only when the origin does not resolve. Tests show that a matrix stored under YTO is the one a "Toronto (YYZ)" search loads. Offline only; not deployed.

## 4. The provisional 0.9 completion factor: keep
**Live evidence:**
- Nuitée hotel requests in V45: 17 of 17 completed, none timed out.
- With V44 (11 of 12), that makes 28 of 29 on time (0.97).
- That supports a factor of at least 0.9.

**Replay evidence:**
- With the calendar, 0.9 is the only tested value that puts a multi-city trip in a slot at both budgets.
- 0.8 loses Lisbon–Madrid at C$2,500.
- 1.0 replaces Barcelona–Lisbon, which ranks first under 0.9, with a 3-city trip, followed by single-city Fort Lauderdale.
- Without the calendar the factor has no effect.

**Decision:**
- Keep 0.9.
- Do not raise it on three searches. Revisit with the calendar fix deployed and at least 10 team searches; 0.95 is the candidate if hotels stay at ≥ 95% on time.

## 5. Checks, pricing and latency
**Failed checks:**
- Both failures were current-engine trips:
  - Frankfurt>Yerevan: live flights US$1,650 against US$720 planned, so the protected budget was exceeded.
  - Lisbon>Antalya: the business-class or date guard.
- No V2 check failed.

**Flights, planned (cached × 1.89) against live:**

| Trip | Planned → live US$ | Live / planned |
|---|---|---|
| MEX | 589 → 592 | 1.00 |
| BNA | 596 → 260 | 0.44 |
| BOG | 919 → 688 | 0.75 |
| CUN | 724 → 414 | 0.57 |

- On these four, the 1.89 calibration over-prices, which is safe but leaves budget unused (budget use 0.45–0.72).
- **Not changed:** four points are too few. The calendar (observed prices, uncalibrated) and the source-tagged legs in PR #248 give the measurement path.

**Hotels, planned against live (internal; not for publication):**
- Close for MEX, BNA and BOG.
- Cancun 525 → 1,100: resort pricing is above the hotel prior.
- Recorded as a destination-specific gap for the hotel prior.

**Latency:**
- Better: 14.1–22.8 s against 26.1–26.5 s for V44.
- No check hit the 22 s deadline.
- V2 planning took 1.8–2.0 s.

## 6. Open items
1. **Deploy `fix/calendar-origin-key`** (owner approval). Then repeat the C$2,500 and C$3,000 team searches to measure the calendar effect live. Budget: at most 40 Ignav requests, as here.
2. **Optional: a V2 C$1,500 search** with the opt-in (about 6–10 Ignav requests), not made without approval.
3. **Flight calibration:** measure by source once calendar legs are live, before any change to 1.89.
4. **Cancun-type hotel gap:** record for the hotel prior; no change now.
