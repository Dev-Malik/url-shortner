#!/usr/bin/env bash
# Inserts N rows (default 10000) with codes lt0000001.. straight into Postgres, so a load test can spread
# requests over many codes. Going through POST /shorten would hit the 10-per-minute rate limit.
# Safe to re-run: existing codes are skipped.
set -euo pipefail
N="${1:-10000}"
docker compose exec -T postgres psql -U shadow -d urlshort -c \
  "INSERT INTO urls (code, long_url)
   SELECT 'lt' || lpad(i::text, 7, '0'), 'https://example.com/load-test/' || i
   FROM generate_series(1, $N) AS i
   ON CONFLICT (code) DO NOTHING"
