#!/usr/bin/env bash
# Checks the nginx + replicas setup end to end. Needs `docker compose up --build -d` to be running.
# Usage: load-tests/verify-lb.sh [base-url]
set -u
BASE="${1:-http://localhost:${APP_PORT:-3001}}"
fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (expected $3, got $2)"; fail=1; fi; }

# 1. Requests are spread across several replicas.
upstreams=$(for _ in $(seq 1 30); do curl -s -o /dev/null -D - "$BASE/health/live" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-upstream"{print $2}'; done | sort -u | wc -l | tr -d ' ')
check "requests reach 3 different replicas" "$upstreams" "3"

# 2. Every response carries a request id.
rid=$(curl -s -o /dev/null -D - "$BASE/health/live" | tr -d '\r' | grep -ci '^x-request-id:')
check "responses carry X-Request-Id" "$rid" "1"

# 3. A client cannot dodge the rate limit by faking X-Forwarded-For (limit is 10 per window).
last=""
for i in $(seq 1 12); do
  last=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/shorten" \
    -H 'content-type: application/json' -H "X-Forwarded-For: 198.51.100.$i" \
    -d '{"url":"https://example.com/lb-check"}')
done
check "12th /shorten is rate limited despite spoofed X-Forwarded-For" "$last" "429"

# 4. Killing one replica does not break redirects (nginx retries on another).
victim=$(docker compose ps -q app | head -1)
docker kill "$victim" >/dev/null
bad=0
for _ in $(seq 1 40); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/health/live")
  [ "$code" = "200" ] || bad=$((bad+1))
done
check "no failed requests right after killing a replica" "$bad" "0"

exit $fail
