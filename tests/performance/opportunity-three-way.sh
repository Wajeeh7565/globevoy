#!/bin/bash
# Three-way offline comparison on identical fixtures (snapshot, --truth booked, same harness):
#   v28    pinned V28 source tree (804de5b) with this branch's harness copied in
#   s1     this tree, FARE_MAP_VERIFICATION_STAGE1=on
#   s1oe   this tree, Stage 1 + FARE_MAP_OPPORTUNITY_CATALOGUE=on (local catalogues)
#   off    this tree, both flags off (parity check against v28)
#   s1b    Stage 1 + shared verification budget (BUDGET, default 20 sends) on every pool page
#   s1oeb  Stage 1 + shared budget + opportunity catalogue
# Usage: tests/performance/opportunity-three-way.sh <out-prefix> <v28-tree> <snapshot.json.gz> <catalogue-dir> [variants]
# No AWS, no provider calls: every provider and storage call is mocked by the harness.
set -u
OUT="$1"; V28="$2"; SNAP="$3"; CAT="$4"; VARIANTS="${5:-v28 s1 s1oe}"
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
export BENCH_SHUFFLE_PAGES="${BENCH_SHUFFLE_PAGES:-3}"
TOR_BUDGETS="${TOR_BUDGETS:-1000,1500,2000,2500,3000,3500,4000,5000}"
OTHER_BUDGETS="${OTHER_BUDGETS:-2000,3000,4000,6000}"
OTHERS="${OTHERS-London (LON),Paris (PAR),Dubai (DXB),New York (NYC),Singapore (SIN),Sydney (SYD)}"
base=(); while read -r k v; do base+=(--env "$k=$v"); done < <(node -e 'const s=require(process.argv[1]);for(const[k,v]of Object.entries({...s.production,...s.variants.release,FARE_MAP_ABROAD_BACKUPS:"on",FARE_MAP_VISITOR_VARIETY:"off"}))console.log(k,v)' "$HERE/ops/fare-map/replay-settings.json")
run() { # variant adults origins budgets tag
  local v="$1" a="$2" o="$3" b="$4" tag="$5" tree="$HERE" extra=()
  case "$v" in
    v28) tree="$V28" ;;
    s1) extra=(--env FARE_MAP_VERIFICATION_STAGE1=on) ;;
    s1oe) extra=(--env FARE_MAP_VERIFICATION_STAGE1=on --env FARE_MAP_OPPORTUNITY_CATALOGUE=on --opportunity-catalogue "$CAT") ;;
    s1b) extra=(--env FARE_MAP_VERIFICATION_STAGE1=on --env "FARE_MAP_VERIFICATION_BUDGET=${BUDGET:-20}") ;;
    s1oeb) extra=(--env FARE_MAP_VERIFICATION_STAGE1=on --env "FARE_MAP_VERIFICATION_BUDGET=${BUDGET:-20}" --env FARE_MAP_OPPORTUNITY_CATALOGUE=on --opportunity-catalogue "$CAT") ;;
    off) ;;
  esac
  (cd "$tree" && node tests/performance/recommendation-investigation.cjs --json --fare-snapshot "$SNAP" --origins "$o" --budgets "$b" --adults "$a" --truth booked "${base[@]}" "${extra[@]}" > "$OUT-$tag-$v-$a.json" 2> "$OUT-$tag-$v-$a.err")
}
for a in 1 2; do
  for v in $VARIANTS; do run "$v" "$a" "Toronto (YYZ)" "$TOR_BUDGETS" tor & done; wait
  if [ -n "$OTHERS" ]; then for v in $VARIANTS; do run "$v" "$a" "$OTHERS" "$OTHER_BUDGETS" oth & done; wait; fi
done
