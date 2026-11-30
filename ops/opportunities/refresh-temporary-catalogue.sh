#!/usr/bin/env bash
# Manual refresh of the temporary 24 h Opportunity Engine catalogue (automatic builds stay
# disabled). Operator workstation only; needs `aws sso login` first. Reads DynamoDB
# (paced, read-only, about 14k reads, about US$0.002); writes only opportunities-firstrun/;
# no provider calls. Publication is atomic per origin and never regresses. Then verifies
# Toronto. Schedule: docs/recs-v2/PRODUCTION_DEPLOYMENT_AND_ROLLBACK.md.
#   bash ops/opportunities/refresh-temporary-catalogue.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
OUT=".cache/catalogue-refresh"; mkdir -p "$OUT"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
eval "$(aws configure export-credentials --format env)"
SDK="${GLOBEVOY_S3_SDK_NODE_MODULES:-$ROOT/.cache/ci-opportunity-integration-backend/node_modules}"
if command -v cygpath >/dev/null; then NP="$(cygpath -w "$SDK");$(cygpath -w "$ROOT/node_modules")"; else NP="$SDK:$ROOT/node_modules"; fi
export NODE_PATH="$NP" AWS_REGION=us-east-2 FARE_MAP_TABLE=globevoy-fare-map \
  FARE_MAP_OPPORTUNITY_BUCKET=globevoy-opportunity-catalogues-216241083409 \
  FARE_MAP_OPPORTUNITY_BUILD=on FARE_MAP_OPPORTUNITY_FARE_RETENTION_HOURS=24
# --during-collector-pass is accepted only with the temporary prefix and the retention cap.
node ops/opportunities/run-after-collector.cjs --supervised --during-collector-pass --prefix opportunities-firstrun \
  --max-calls 25000 --rcu-per-sec 200 > "$OUT/build-$STAMP.log"
tail -1 "$OUT/build-$STAMP.log" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);
  console.log(JSON.stringify({event:j.event,builtAt:j.builtAt,reason:j.reason,pass:j.duringPass?.progress||j.pass?.progress,reads:j.expansion?.usage?.calls,published:j.generation?.published}));
  if(!j.built){process.exitCode=1}})"
node ops/opportunities/verify-catalogues.cjs --bucket "$FARE_MAP_OPPORTUNITY_BUCKET" --prefix opportunities-firstrun --require YTO > "$OUT/verify-$STAMP.json"
node -e "const j=require(process.argv[1]);console.log(JSON.stringify({ok:j.ok,expired:j.expired.length,errors:j.errors.length,requiredMissing:j.requiredMissing}));if(!j.ok)process.exitCode=1" "$(cd "$OUT" && pwd)/verify-$STAMP.json"
