# V51 destination admission audit

Run the audit on the authorized December 5 handoff and the separate historical metadata handoff. The tool writes a decision per row to standard output and does not alter eligibility. The data files stay outside Git.

```text
node ops/planner-v2/v51-admission-audit.cjs <v50 handoff> <v49 metadata or -> <owner schedule aggregate or -> <optional same-cutoff dated proof or ->
```

The handoff contains 412 eligible reference markets, 45 estimate-only candidates and 98 collector candidates. Estimate-only identities use the stable registry ID and approved provider mappings. Dynamic identities use the independent catalogue ID, physical airport membership, coordinates and IANA time zone. Known unavailable airports remain excluded, and a provider or airport alias cannot become a second destination. The five-property supply threshold follows the prior coverage screening. The summary and mapping support only planning, and leave any live hotel offer unknown.

There are **0 ready for controlled admission**, **91 needing evidence**, and **52 currently unsuitable** because the held Agoda summary has fewer than five qualifying properties under the applicable key. Twenty estimate-only and 32 dynamic markets have both stable identity and supported accommodation. These 52 are a priority list for dated evidence, equivalent to roughly 12.6% of the 412 prevailing eligible markets if every one eventually passes. Month-level coverage does not prove a specific date pair, itinerary or price. The manifest shows each gap and preserves earlier schedule or identity context separately.

For controlled admission, supply both fresh, directed physical-airport legs, applicable protection, dates and operating evidence, as well as attested stay and budget compatibility against the same cutoff. For connections, attach the exact operating segments and protected-ticket evidence. Inspect the evidence before interpreting the class as permission to change settings.

The December 5 production-scope handoff independently shows metro normalization adding eight outbound markets, including one with an observed return under Shanghai’s SHA code. Two-way coverage moved from 202 to 203 of 412. The outbound-only count moved from 45 to 52. These are coverage differences in the recorded audit. The fixes leave independent satellites and market IDs separate.
