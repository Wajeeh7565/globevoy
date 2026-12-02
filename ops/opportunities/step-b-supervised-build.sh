#!/bin/bash
# Step B: supervised first opportunity-catalogue build on the collector machine (Session Manager).
# Run ONLY after approval. Writes only s3://<bucket>/opportunities-firstrun/ (never read by any
# Lambda); DynamoDB reads only; no provider calls; automatic builds stay OFF (the build setting is
# passed to this one command, /etc/globevoy/fare-map.env is not changed).
#
#   sudo touch /etc/globevoy/hold          # keep the machine on after the collector pass
#   sudo -u globevoy bash /opt/globevoy-opportunities/ops/opportunities/step-b-supervised-build.sh <commit> [--plan-only]
#   sudo rm /etc/globevoy/hold             # afterwards; the collector itself is never touched
set -euo pipefail
COMMIT="${1:?approved commit}"; MODE="${2:-}"
BUCKET=globevoy-opportunity-catalogues-216241083409
DIR=/opt/globevoy-opportunities           # separate worktree: the collector checkout is untouched
export AWS_REGION=us-east-2 FARE_MAP_TABLE=globevoy-fare-map AWS_PAGER=
log() { echo "[step-b] $*"; }

log "1/7 identity and role"
aws sts get-caller-identity --query Arn --output text | grep -q 'assumed-role/globevoy-fare-map-collector/' || { log "not the collector role"; exit 2; }

log "2/7 code in a separate worktree at $COMMIT"
if [ ! -d "$DIR/.git" ] && [ ! -f "$DIR/.git" ]; then git -C /opt/globevoy fetch -q origin integration/opportunity-engine-rc && git -C /opt/globevoy worktree add --detach "$DIR" "$COMMIT"; fi
git -C "$DIR" fetch -q origin integration/opportunity-engine-rc; git -C "$DIR" checkout -q --detach "$COMMIT"
[ "$(git -C "$DIR" rev-parse HEAD)" = "$(git -C "$DIR" rev-parse "$COMMIT^{commit}")" ] || { log "commit mismatch"; exit 2; }
cd "$DIR"
[ -d node_modules/@aws-sdk/client-s3 ] || npm install --no-save --no-audit --no-fund @aws-sdk/client-dynamodb@3.922.0 @aws-sdk/client-s3@3.922.0 >/dev/null

log "3/7 collector pass state (must be completed, no error)"
STATE=$(aws dynamodb get-item --table-name "$FARE_MAP_TABLE" --key '{"pk":{"S":"META#job"},"sk":{"S":"full-pass-worldwide"}}' --query 'Item.state.S' --output text)
node -e 'const s=JSON.parse(process.argv[1]);console.log(JSON.stringify({startedAt:s.startedAt,completedAt:s.completedAt,lastError:s.lastError,progress:`${s.index}/${s.tasksTotal}`}));if(!s.completedAt||s.lastError)process.exit(3)' "$STATE" || { log "collector pass not complete: wait for it"; exit 3; }

log "4/7 bucket access (first-run prefix only)"
aws s3api list-objects-v2 --bucket "$BUCKET" --prefix opportunities-firstrun/ --max-items 1 >/dev/null

log "5/7 plan (no AWS calls)"
node ops/opportunities/run-after-collector.cjs --plan
[ "$MODE" = "--plan-only" ] && { log "plan only: stop"; exit 0; }

log "6/7 supervised build: opportunities-firstrun/, <=25000 calls, 200 RCU/s, <=95 min"
FARE_MAP_OPPORTUNITY_BUILD=on FARE_MAP_OPPORTUNITY_BUCKET="$BUCKET" timeout 95m node ops/opportunities/run-after-collector.cjs --supervised | tee /tmp/opportunity-firstrun.log | tail -1

log "7/7 verification (read-only)"
node ops/opportunities/verify-catalogues.cjs --bucket "$BUCKET" --prefix opportunities-firstrun --require YTO,LON,PAR,DXB,NYC,SIN,SYD > /tmp/opportunity-firstrun-verify.json && RESULT=pass || RESULT=fail
node -e 'const r=require("/tmp/opportunity-firstrun-verify.json");console.log(JSON.stringify({ok:r.ok,published:r.published,supported:r.supportedOrigins,groups:r.groups,legsWithoutInputFare:r.legsWithoutInputFare,fieldViolations:r.fieldViolations.length,requiredMissing:r.requiredMissing,expired:r.expired.length,errors:r.errors.length}))'
log "verification: $RESULT"
log "done. Review /tmp/opportunity-firstrun*.json; nothing was written outside opportunities-firstrun/."
