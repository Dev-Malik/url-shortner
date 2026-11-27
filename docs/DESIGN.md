# DESIGN

Design decisions and tradeoffs: what was chosen, why, and what would be better in a different situation.

## Short codes: random base62 (7 characters)

- Random codes are not guessable in order, and need no coordination between replicas.
- Two requests can pick the same code, so `createShortUrl` retries on a unique violation (up to 5 times). The `UNIQUE` constraint on `urls.code` is what guarantees correctness.
- **Alternative:** encode a database sequence (`BIGSERIAL`) in base62. Never collides and needs no retry, but codes are guessable in order. Better when links are private by design, or collisions are expensive.

## Redirect status: 302, not 301

- Browsers cache a 301 and stop asking the server, so repeat visits would never be counted and links could not be changed or expired.
- **Alternative:** 301 reduces server load and is better for SEO. Better when there is no analytics and links never change.

## Postgres is the source of truth, Redis is a cache

- Redirects read Redis first (1 hour TTL) and fall back to Postgres, so a Redis outage slows things down but does not break them.
- The Redis client fails fast (no offline queue, 200 ms command timeout) so a sick cache never slows requests.

## Rate limiting: fixed window in Redis, fail open

- `INCR` + `EXPIRE NX` in one `MULTI`: simple, atomic, shared by every replica.
- Fixed windows allow a burst of up to 2x the limit across a window boundary. **Alternative:** sliding window or token bucket, smoother but more code.
- If Redis is down, requests are let through. Availability wins over abuse protection here. **Alternative:** fail closed on endpoints where abuse is costly.

## Running several replicas behind nginx

- 3 app copies, one public entrance. Counters and cache live in Redis, never in app memory, so any copy can serve any request.
- nginx overwrites `X-Forwarded-For` with the real client address, and the app trusts it only from private network ranges (`TRUST_PROXY`). Without this every visitor would share one rate-limit counter.
- nginx retries on another replica only on connection errors or timeouts, and never replays a POST it already sent.
- Known limits: nginx only learns a replica is bad when a real request fails (a dead replica can cost one request about 2 s), and nginx, Postgres and Redis are still single points of failure.
- **Alternative:** Traefik or HAProxy probe `/health/ready` actively. Better when containers change often.

## Health checks: live and ready are different questions

- `/health/live`: the process is up. Never touches a dependency, so a database blip cannot cause restarts.
- `/health/ready`: Postgres answers `SELECT 1` within 1 s and the process is not shutting down. Redis is excluded because the app works without it.

## Graceful shutdown

- On SIGTERM: stop accepting requests, finish in-flight ones, flush clicks, close connections. A timer forces exit after 8 s, before Docker's 10 s SIGKILL.

## Click analytics: count in Redis, flush to Postgres in batches

- A redirect does one fast Redis `INCR` and never waits for it. Postgres is written every 10 s in one batched `UPDATE`.
- **Why not one INSERT per click:** it puts a database write on the busiest route.
- **Why not counters in app memory:** each replica would hold part of the count, and a restart would lose it.
- Replicas all run the flusher. `SPOP` gives each code to exactly one of them, and `GETDEL` reads and clears a counter in one step, so clicks are never counted twice.
- If Postgres rejects a batch, the counts are put back in Redis for the next flush. A crash between `GETDEL` and the `UPDATE` loses those clicks (at-most-once). Acceptable for analytics, not for money. **Alternative:** Redis Streams with acknowledgements, at-least-once with deduplication.
- `GET /stats/:code` returns stored clicks plus the ones still waiting in Redis, so it is never 10 s stale.
- Counts include bots and link-preview fetches. **Alternative:** filter by `User-Agent`, or count unique visitors.
- Only a count is stored, not each click. **Alternative:** a `clicks` event table (time, referrer, country) answers more questions, but grows without bound and needs partitioning or retention.

## Migrations

- Plain SQL files applied in order by a one-shot job that finishes before the app starts. Each runs in a transaction recorded in `schema_migrations`.
- Safe because only one migrator runs. Running them at app boot with several replicas would need a lock (e.g. a Postgres advisory lock).
- `002` adds a column with a constant default, which Postgres 11+ does instantly. A volatile default or a huge table would need a batched backfill and a `lock_timeout`.
