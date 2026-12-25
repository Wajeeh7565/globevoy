# Offline benchmark of the trip bank

Runs GlobeVoy's own search code against invented suppliers. No network, no key, no request to anybody. **It is a simulation:** it compares versions
under equal conditions and finds faults; it does not prove what customers will see.

## Try it without private data

```
node ops/trip-bank/benchmark/example-world.cjs .cache/example/data
```

writes a small invented world (16 cities, invented prices). Then, with `BENCH_DATA` set to that folder and `BENCH_OUT` to a folder for results:

```
node ops/trip-bank/benchmark/bench.cjs A 1 2 1
node ops/trip-bank/benchmark/bench.cjs F 1 2 1
node ops/trip-bank/benchmark/report.cjs <BENCH_OUT>
```

The arguments are version, seed, counted days, and days for filling the bank first.

| Version | What it is |
|---|---|
| A | V55, today's search |
| B | The trip bank as tested live, for everybody. Needs `OLD_ROOT`, a checkout of `548842c` |
| C | The daily plan of PROD-001: one adult, C$2,500 or more. Needs `OLD_ROOT` |
| D | New search, half of the cities checked again every day (a 48-hour cycle) |
| E | New search, adaptive checker every four hours |
| F | **Final:** E, and customers' own checks fill the bank too |

B and C need `bench.cjs banks <seed> <days> <warm>` once for each seed.

## What is recorded and what is invented

| Part | Source |
|---|---|
| Saved fares, calendar prices, hotel price index | A private snapshot of December 2026, not in this repository |
| Difference between saved and live prices, reply times, lost answers, landing days | Fitted to the live checks of November and December 2026, then drawn at random from the seed |
| Mix of budgets, party sizes, months and hours | Real December searches, as weights only |
| Every single live price and reply | Invented |

The same seed gives every version the same customers, prices, reply times and faults.

**How close is it?** Replaying the 50 live pairs gave V55 almost exactly (trips, full pages, requests, Explore clicks). For the bank it is
**too friendly**: about a third too many multi-country trips, and Explore clicks succeed 80% of the time against 70% live.

## Files

| File | What it does |
|---|---|
| `clock.cjs` | A clock that jumps, so that waiting costs no time. Load it before any product code |
| `world.cjs` | The suppliers: prices, routes, replies |
| `table.cjs` | The fare-map table in memory |
| `site.cjs` | The website and the checker around these |
| `faults.cjs` | Bad days: `FAULT=<name>`, 14 kinds |
| `bench.cjs`, `report.cjs` | Run and add up |
| `strategies.cjs` | Compares refresh plans for the checker without running the website |
| `example-world.cjs` | The invented world for trying things out and for the tests |
