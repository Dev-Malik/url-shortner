# URL Shortener

![CI](https://github.com/Dev-Malik/url-shortner/actions/workflows/ci.yml/badge.svg)

A URL shortener built with TypeScript, Fastify, Postgres and Redis. The goal was not just a working API but the engineering around it: caching, rate limiting, click analytics, running several replicas, and measuring what it can handle.

## Architecture

```
                         ┌──────────────┐
  visitor ──────────────▶│    nginx     │  one public entrance (port 3001)
                         └──────┬───────┘  passes the real client IP, retries a dead replica
                  ┌─────────────┼─────────────┐
                  ▼             ▼             ▼
              ┌───────┐     ┌───────┐     ┌───────┐
              │ app 1 │     │ app 2 │     │ app 3 │   Fastify, no state in memory
              └───┬───┘     └───┬───┘     └───┬───┘
                  └──────┬──────┴──────┬──────┘
                         ▼             ▼
                  ┌────────────┐  ┌──────────┐
                  │   Redis    │  │ Postgres │   source of truth
                  │ cache,     │  │ urls,    │
                  │ rate limit,│  │ click    │
                  │ click count│  │ totals   │
                  └────────────┘  └──────────┘
```

A redirect reads Redis first and falls back to Postgres on a miss, so a Redis outage makes things slower but does not break them. Counters and cache live in Redis, never in app memory, so any replica can serve any request.

## Features

- **Shorten:** `POST /shorten` returns a random 7-character base62 code for an `http`/`https` URL. Optionally choose your own `alias` and set `expiresInSeconds` (up to one year).
- **Redirect:** `GET /:code` answers `302`, served from Redis when cached. Expired and unknown codes answer `404`.
- **Click stats:** `GET /stats/:code` returns the click count. Clicks are counted in Redis and flushed to Postgres in batches, so counting never slows a redirect.
- **Rate limiting:** Redis-backed fixed window per client IP on `/shorten` and `/stats`. It fails open if Redis is down.
- **Expiry:** an expired link stops redirecting immediately, even if it is still cached. An hourly job deletes rows that expired more than 30 days ago.
- **Operations:** nginx in front of 3 replicas, separate `/health/live` and `/health/ready` checks, graceful shutdown, SQL migrations, and a multi-stage Docker image running as a non-root user.

## Try it

```bash
curl -X POST localhost:3001/shorten \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/some/long/path","alias":"demo","expiresInSeconds":3600}'
# 201 {"code":"demo","shortUrl":"http://localhost:3001/demo"}

curl -i localhost:3001/demo        # 302, Location: https://example.com/some/long/path
curl localhost:3001/stats/demo     # {"code":"demo","clicks":1}
```

| Status | Meaning |
|---|---|
| `400` | invalid body, a private or internal address, or a reserved alias (`health`, `stats`, `shorten`) |
| `409` | alias already taken |
| `429` | rate limit hit (`Retry-After` header says when to retry) |
| `404` | unknown or expired code |

## Performance

Measured with k6: 50 virtual users for 20 seconds, each request picking a random one of 10,000 codes, through nginx. Mean of 3 runs, everything on one Mac.

| Replicas | Click counting | Requests/s | Median | p95 | p99 |
|---|---|---|---|---|---|
| 1 | on | 2,766 | 13.1 ms | 46.9 ms | 63.7 ms |
| 3 | on | 5,756 | 4.8 ms | 27.2 ms | 37.3 ms |
| 3 | off | 6,642 | 4.1 ms | 25.2 ms | 33.4 ms |

- Going from 1 to 3 replicas roughly **doubled throughput** (about 2.1x) and cut median latency to about a third.
- Click counting costs little. The measured difference is within run-to-run noise at 1 replica, and the 3-replica runs overlap too much to call.
- Not yet measured: which component limits throughput (CPU per container was not recorded), cache misses and 404s, and `POST /shorten` under load.

Full tables, setup and caveats: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Design decisions

Each decision, with the alternative and when it would be better, is written up in [docs/DESIGN.md](docs/DESIGN.md). The ones worth knowing:

- **Random codes, not counter-based:** codes can't be guessed in order. A unique constraint plus retry handles collisions.
- **302, not 301:** browsers cache a 301 and would stop counting visits.
- **Cache entries carry their own expiry:** every cache hit checks the expiry time, with a Redis TTL as a second safeguard, so a cached link can't outlive its expiry.
- **Clicks are counted in Redis and flushed in batches:** one fast `INCR` per redirect instead of a database write on the busiest route. The cost is that a crash can lose a few seconds of counts, which is acceptable for analytics and not for money.
- **`X-Forwarded-For` is overwritten by nginx and trusted only from private networks:** otherwise all visitors would share one rate-limit counter, or an attacker could fake their IP.
- **Private and internal URLs are rejected** (`localhost`, `10.x`, `169.254.169.254`, IPv6 loopback, and numeric tricks like `http://2130706433`), as a first layer against SSRF. There is no DNS lookup, so this is not enough on its own if the server ever fetches submitted URLs.
- **Fail open on Redis:** availability is chosen over abuse protection for this app.

## Run locally

**Everything in Docker (one command):**

```bash
docker compose up --build    # Postgres, Redis, migrations, 3 app replicas, then nginx on http://localhost:3001
# port taken? APP_PORT=3999 docker compose up --build
```

**Develop with the app on your machine** (Postgres and Redis in Docker):

```bash
cp .env.example .env                    # then set DATABASE_URL to match docker-compose.yml
docker compose up -d postgres redis
npm install
npm run migrate
npm run dev
npm test
```

**Load tests** (with the full stack running):

```bash
load-tests/verify-lb.sh                 # replicas share traffic, request ids, faked IPs don't dodge the limit, a killed replica is survived
load-tests/seed.sh                      # inserts 10,000 test links
k6 run load-tests/redirect.k6.js        # BASE_URL, CODES, VUS, DURATION, MISS_RATE can be set
load-tests/run-matrix.sh                # replicas {1,3} x click counting {on,off}, results in load-tests/results/
```

`CLICK_COUNTING_ENABLED=false` turns click counting off, which the matrix uses to measure its cost.

## Stack

TypeScript (strict) on Node 22, Fastify, Postgres 17, Redis 7, Zod for validating config and input, nginx, Docker Compose, Vitest, k6, GitHub Actions.

## Project layout

```
src/
  routes/       HTTP handlers (no business logic)
  services/     business logic: urls, analytics, cleanup, rate limiting
  db/           Postgres pool and SQL migrations
  cache/        Redis client and cache helpers
  middleware/   rate limiting, error handling
  lib/          small helpers
tests/          unit and integration tests
load-tests/     k6 scripts and helpers
nginx/          load balancer config
docs/           design decisions, benchmarks
```

## Known limits

- nginx, Postgres and Redis are single points of failure.
- `/stats/:code` is public: anyone with a code can read its count.
- Aliases are first come, first served, and there is no blocklist for misleading words.
- A public hostname that resolves to a private IP is not caught (no DNS lookup).
- Counts include bots and link-preview fetches.
