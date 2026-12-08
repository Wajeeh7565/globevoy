# GV-V54 Phase 2 task G: Fargate feasibility for the recommendation backend

Assessment only. Nothing was provisioned, migrated or reconfigured. Builds on `FARGATE_LAMBDA_PARITY.md` (GV-DOCKER-004)
and `FARGATE_FULL_WEBSITE_DEMO.md`, whose container image (`Dockerfile.fargate-demo`) already runs the Lambda code.

## Current production shape (read-only check, 7 December 2026)

| Item | Value |
| --- | --- |
| Function | `globevoy-recommendations`, us-east-2, x86_64, 1,769 MB, 90 s timeout, 512 MB ephemeral, no reserved concurrency |
| Entry | Function URL serving `$LATEST` (classic frontend URL; must stay stable) |
| Live work per search | Ignav flight checks (deadline about 22 s), Nuitee rates (p50 4.9 s, p90 8.2 s, max 10.5 s in the V54 acceptance run) |
| Per-container state | in-memory Ignav fare cache (500 entries), Nuitee rate cache, one DynamoDB client per region (since #301) |
| Batch work | calendar collection (`ops/ignav/run-calendar-events.cjs`) and schedule collection (`ops/schedules/collect-schedules.cjs`) run from an operator machine |

## What Fargate would change

| Concern seen in V53 and V54 | Lambda today | Fargate |
| --- | --- | --- |
| EMFILE (socket exhaustion) | Root cause was a per-call DynamoDB client; fixed in #301. Lambda's 1,024 descriptor limit stays a hard ceiling | Higher configurable `nofile`; the same leak would still exhaust a long-lived task, so the #301 fix matters more, not less |
| Cache hit rate | Caches die with each container; concurrent searches land on cold containers | One long-lived process shares its in-memory caches across all searches |
| Cold starts | Present on scale-out | None for warm tasks; scale-out takes 30-60 s per task |
| Long verification | Bounded by the 90 s timeout and Function URL response limits | No per-request ceiling; deadlines remain an application choice |
| Batch collectors | Operator laptop, credentials expire mid-run (seen in V54 Phase 1) | ECS scheduled tasks with a task role: the strongest case for Fargate |
| Cost at low traffic | Pay per invocation | Always-on minimum (below) |

## Indicative monthly cost (list prices, us-east-2, to be confirmed before any decision)

- One task, 0.5 vCPU and 1 GB: about US$18/month (US$0.04048 per vCPU-hour, US$0.004445 per GB-hour, 730 h).
- Two tasks for availability: about US$36/month. Matching today's 1,769 MB needs 2 GB tasks: about US$22 each.
- Application Load Balancer: about US$16/month plus LCU charges, unless an existing entry point is reused.
- Scheduled batch tasks (calendar, schedules): cents per run at these volumes.

## Blocking requirements before any migration

1. **URL stability.** The classic frontend calls the Function URL. A Fargate API needs a new origin, CORS on that
   origin, Cognito callback and logout review, and a frontend change; or a CloudFront route in front of both.
2. **Origin and session checks.** GV-DOCKER-004 showed the production session, saved trips and profile routes reject
   non-canonical origins. That is correct and must not be loosened for a migration.
3. **Secrets and IAM.** A task role needs the same least-privilege secret reads as the Lambda role (Ignav, Nuitee,
   Travelpayouts, Cognito) and no more. AeroDataBox and SerpApi stay operator-only.
4. **Budget guards.** The Ignav control table, caps (billing 4,750, daily 670, calendar 1,090) and kill switches are
   shared state in DynamoDB, so they carry over unchanged. Every in-memory limit must be checked for per-process
   assumptions before more than one task runs.
5. **Rollback.** Keep the Lambda and its Function URL deployed and unchanged until a Fargate path passes the same
   acceptance suite (A0/A1/A2 manifests) with matched results.

## Recommendation

Do not migrate the public recommendation API now. #301 removed the EMFILE cause, and the remaining latency is
provider time that Fargate would not shorten. The first, lowest-risk use is **ECS scheduled tasks for the batch
collectors** (calendar and schedule collection). That removes operator-credential expiry from paid runs and gives
stable descriptors and logs, with no change to customer traffic. Revisit the API once the batch tasks have run for a
month, and only with an owner-approved infrastructure plan.
