# V50 experience-first replay

This offline tool attaches a local observer to the protected incumbent planner pool, derives timed opportunities, requires direction- and date-matched fare evidence for every timed leg and combines the resulting candidates with the protected price lane. It runs no live verification. The four options are candidate-pool views. A missing option means the replay lacked an eligible candidate with the required improvement. The alternative travel-first ordering exposes the sensitivity of the displayed choices to different preference priorities.

```text
node ops/planner-v2/v50-offline.cjs <local-fare-snapshot> <owner-json-folder-or-dash> <combined-archive-and-experience-checkout-or-dash>
```

Each invocation uses one observation cutoff and filters missing, expired, estimated, mirrored and outside-72-hour fare observations. Published dated schedule evidence must have been observed by that cutoff. The original Pearson sample has an unknown observation timestamp and is used as a separate, price-independent inventory. Keep the original responses and per-fare evidence out of Git. Public January schedule coverage is partial. February scenarios intentionally retain their comparable price arm and report that they fall outside the held public schedule window.

The origin and date determine gateway strength from timed nonstop or one-stop paths of at least 3,000 km. The offline Toronto experiment restricts scheduled endpoints to YYZ. It carries forward up to four observed outbound dates per gateway on a broad window. A regional onward flight shares a documented region or takes at most four hours, and it requires a dated return to YYZ. Timed stays use the shared FIX-4 guard and actual destination-local arrival dates. Published train evidence is an excursion lead. A protected connecting fare needs the exact operating legs, same-ticket evidence, terminal data and an applicable minimum connection time. A partial sample cannot establish service absence, weekly frequency or seasonal flexibility.

Verification comparisons use the incumbent eight-check and 20-send bounds. The experimental portfolio also cannot exceed the incumbent's modeled send usage for the same search. It protects the lowest modeled cost first and evaluates market coverage, gateway concentration, intercity diversity, dated repeats, overlap in request keys and interest/risk trade-offs. Keep it outside serving.

For the row-level destination review, supply the approved 29 dynamic and 40 estimate-only records with canonical IDs, exact airports, directional evidence references, accommodation IDs and source provenance. The same-runtime ablation compares the existing Agoda lookup with the market-code-only lookup. Preferred-airport changes require the matching review branch and separate before/after evidence.
