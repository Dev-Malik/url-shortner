#!/usr/bin/env bash
# Runs redirect.k6.js for replicas {1,3} x click counting {on,off}. Each combo: recreate the app containers,
# warm the cache with an unrecorded run, then record one measured run to load-tests/results/.
# Usage: ./load-tests/run-matrix.sh [run-number]   (results land in results/<combo>-run<N>.json)
set -euo pipefail
cd "$(dirname "$0")/.."
RUN="${1:-1}"
mkdir -p load-tests/results

for replicas in 1 3; do
  for clicks in true false; do
    echo "=== replicas=$replicas clicks=$clicks (run $RUN) ==="
    CLICK_COUNTING_ENABLED=$clicks docker compose up -d --scale app=$replicas --force-recreate app nginx >/dev/null 2>&1
    until [ "$(docker compose ps app --format '{{.Status}}' | grep -c healthy)" -eq "$replicas" ]; do sleep 1; done
    sleep 2
    k6 run -q --duration 10s --no-summary load-tests/redirect.k6.js >/dev/null 2>&1 || true   # warm-up, not recorded
    k6 run -q --summary-export "load-tests/results/r${replicas}-clicks-${clicks}-run${RUN}.json" load-tests/redirect.k6.js 2>&1 | grep -E "http_req_duration|http_reqs|http_req_failed" || true
  done
done
# Leave the stack in its normal state.
docker compose up -d --scale app=3 --force-recreate app nginx >/dev/null 2>&1
