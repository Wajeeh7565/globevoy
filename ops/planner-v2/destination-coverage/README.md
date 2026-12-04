# Offline Toronto destination-coverage replay

Run with Node.js 22 or later and the authorized local fare snapshot. No network client is used.

```text
node ops/planner-v2/destination-coverage/replay.cjs <local-fare-snapshot-v4.json.gz>
node ops/planner-v2/destination-coverage/replay.cjs <local-December-handoff.json> --preflight
node --test tests/backend/destination-coverage.test.cjs
```

The first command compares four arms for C$1,500, C$2,500 and C$4,000, with January and February 2027 departures. The independent comparisons share an observation cutoff, the previous 72 hours of eligible observations in that snapshot, lodging models, modeled budgets and shared FIX-4. The code holds four start dates per gateway-month, three stays maximum, 400,000 search labels and a 2.3-second search budget per search. Each arm uses the partitions for the same 24 incumbent affordability markets and the same bounded file-only collector supplement. Verification is a plan with up to eight checks and 20 unique modeled sends. D can only use C's planned sends or fewer.

The historical comparison uses the monthly collector replay partitions under the default date-pass-off configuration. It does not query the optional date-pass reader or combine the November partition snapshot with the December handoff.

- **A** uses the normal registry V2 catalogue, chance-constrained solver, ranker and verification plan on the shared input.
- **B** limits the candidate catalogue to the observed root and onward collector frontier. Reviewed records keep their existing intelligence. Compatible collector-only cities use their own evidence and conservative stay ranges.
- **C** searches the union and retains feasible A options at the same or a lower estimate. The four-date cap applies to the combined pool.
- **D** uses the exact C pool. It protects the first choice and the cheapest and highest-ranked checked product per represented trip shape. Within the same shape, it substitutes an alternative only when the ranking, price, budget chance and known requested-interest fit do not worsen, and repetition falls. The candidate queue still permits one checked date per unordered city set.

Collector-only eligibility uses the existing V1 dynamic catalogue and Agoda supply summary, with explicit city, physical airport and metro ambiguity checks. An eligible candidate needs five qualified local properties, a sampled partition with 15 distinct routes in a month and an observed directed home market. New destinations keep unknown interests and schedule timings unknown. Their modeled regional lodging carries the existing 15% V1 margin. At most one collector-only destination is allowed per trip. Existing monthly fare estimates retain their date-imputed flags and no collector-only leg can use a mirrored price. A group label is a priced gateway or onward lead. It is independent of scheduled connectivity and provider approval.

Reports show coverage at admission, feasible discovery and modeled verification. Usable hours come from FIX-4, with inferred arrival offsets where no schedule exists. The report gives exact observed-date counts separately from moved and mirrored price estimates. Supply is a historical summary, and there are no actual display or booking outcomes. Runtime covers local processing. The command reports the median of three passes with rotating A/B/C order, with shared intake reported separately. Keep supplier records and generated outputs out of Git.
