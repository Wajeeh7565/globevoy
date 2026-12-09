# GlobeVoy — GV-V55.1-R2 Proposed Stable Team Baseline

**Status:** Validated in live production team testing (`2026-12-09`); both temporary flags restored to `<unset>` pending separate team-baseline activation approval.  
**Do NOT activate publicly** (`PLANNER_V2_MODE` remains `<unset>`).

## 1. Deployed Artifacts & Rollback References
- **Git `main` commit:** `903bdcfe8395cdf4516b796c2fa41559f2283d9a` (merge of PR `#310`, reviewed head `68a1b9cb34627b940c2ba16c73e223afb36dba8f`, `main` CI `148046618013` `success`).
- **Production Backend Lambda (`globevoy-recommendations`, `us-east-2`):**
  - Published Version: **`56`** (`CodeSha256: P9LwJTEKfRieieKYrqowGEsIIGiO97zybF+UUYbeoK4=`, `.cache/v55-1-r2-rc.zip`).
  - Verified Backend Rollback ZIP: `.cache/v55-r3-rc.zip` (`CodeSha256: 04VqBSfMYteZLOpu0NN4j92nNeJVIljV+c+VCcrinBw=`, Lambda Version `55`).
- **Production Frontend Amplify (`dttux5e6ddtzb`, branch `main`):**
  - Active Job: **`285`** (`.cache/v55-1-r2-frontend.zip`, SHA-256 `bee480b517f4ecbce50fdb4d46f946661a6034ba197225247ed540294d379fa1`).
  - Verified Frontend Rollback ZIP: `.cache/frontend-rollback-865dffc.zip` (SHA-256 `aff49c5ef8d3687cc8fd6e4ad8ddc3c660273457a99eaba6e33709397173fc97`, exact `508/508` capture of Job `284` / `865dffcd`).

## 2. Proposed Stable Team-Lane Configuration (Subject to Activation Approval)
Keep all existing production settings unchanged (`FARE_MAP_VERIFICATION_BUDGET=20`, `PLANNER_V2_TEAM_MODE=on`, `PLANNER_V2_LIVE_SLOTS=2`, `PLANNER_V2_LIVE_DEADLINE_MS=22000`, `PLANNER_V2_HOTEL_PREFETCH=on`), and enable **only** these two team-scoped flags:
- `PLANNER_V2_QUALITY_V55=on` (AWS `PI#city` + `MEM#hotel` + per-night holiday hotel priors, multi-city ranking balance, cross-engine diversity, V1 pre-screening)
- `FARE_MAP_BUDGET_HARDENING=on` (Toronto high-budget parity `> C$4,000`, Round-1 width `<= 3`, `hardCost` reserves, `prefetchLimit: 2`, arrival-aware Stop-0 prefetch, strict private-room/occupancy/fee verification, honest single-card low-utilization fallback label)

Keep all unrelated experimental flags `<unset>` (`PLANNER_V2_MODE`, `SCHEDULE_PRESCREEN`, `FARE_MAP_DEADLINE_SCHEDULER`, `FARE_MAP_ADAPTIVE_REPAIR`, `FARE_MAP_ADAPTIVE_UPGRADE`, `IGNAV_CALENDAR_COLLECT`, `IGNAV_CALENDAR_APPROVED`).

## 3. Live Validation Evidence (`2026-12-09`)
- **Authenticated Team V2 (`s_a685298f21ab751ff524347d`, Toronto C\$5,000 flexible, 1 adult, 1 room):**
  - **Displayed (`3 / 3` live-verified, `0` city overlap, `17.88s` total / `12.69s` verification):**
    1. *Best use of your budget:* **Warsaw → Prague → Madrid** (`13n`, Feb 11–25, `C$3,777.47`, `75.5%` — pre-topup `C$3,218.49` vs `p50Usd $2,659.86`, upgraded `+C$558.98` via `rateCache` for `+0.87` rating + `1` refundable stay).
    2. *Lowest cost:* **Cartagena** (`6n`, Jan 8–14, `C$1,372.87`, `27.5%`, `C$43` fee verified, `0` Ignav sends via shared cache).
    3. *Something different:* **Calgary → San Francisco** (`10n`, Jan 19–30, `C$1,826.23`, `36.5%`, `3/3` nonstop flights, `C$10` fee verified, `2` unconfirmed rooms rejected).
  - **Efficiency & integrity:** **`9` Ignav sends (`\$0.018 USD`, `3.0` Ignav per shown card, `2` shared cache hits) + `8` Nuitée sends (`7` request-cache hits, `0` Stop-0 overnight misses on `YYZ>WAW`) = `17 / 20` combined sends**; `0` bare `ownConstant` hotel fallbacks (`piAvailable: 467`, `memAvailable: 170`, `holidayAdjustments: 14,217`); `0` budget/party/date/fee violations.
- **Public Guest V1 Isolation (`s_743dcbf17ec8406c9c76a5bc`, Toronto C\$5,000 flexible, guest):**
  - `engine=current`, `0` Planner V2 invocations, `0` hardening/prefetch side effects, returned **Rome → Yerevan → Stockholm** (`19n`, `C$4,356.36`, `87.1%`, `C$96` Rome fee verified) in `17.12s` (`9` Ignav + `6` Nuitée = `15 / 20`).

## 4. Next Approved Roadmap Steps
1. **AeroDataBox Stage 1:** Small 2-airport representative-week pilot across the next 6 supported months to validate the `schemaVersion >= 2` monthly derived dataset (zero raw retention `> 7d`, neutral unknown handling) before broader collection.
2. **GV-V56 Experience Portfolio:** Follow [`V56-EXPERIENCE-PORTFOLIO-PLAN.md`](./V56-EXPERIENCE-PORTFOLIO-PLAN.md) (Phase V56.1 shared-cache 4-option extraction → V56.2 explicit-consent `+C$100–C$200` budget flex UX → V56.3 dynamic Group 1 gateway + Group 2 onward destination builder).
