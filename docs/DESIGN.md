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

## Custom aliases

- `alias` is 3-32 letters or digits (the same characters a code can have), taken on a first-come basis. The `UNIQUE` constraint decides a tie, and the loser gets `409`. There is no "check, then insert", because two requests could both pass the check.
- Reserved words (`health`, `stats`, `shorten`, any letter case) are rejected, because those paths belong to the app.
- An alias stays taken even after its link expires, since the row remains. **Alternative:** let an expired alias be reclaimed with `INSERT ... ON CONFLICT DO UPDATE ... WHERE expires_at < now()`. Friendlier, but the old click count would need resetting.
- Not done: blocking misleading words (e.g. "login"). Aliases make convincing phishing links easy; the rate limiter on `/shorten` is the only brake. **Alternative:** a blocklist, or requiring an account.

## Link expiry

- `expiresInSeconds` (1 to one year) becomes `expires_at = now() + N seconds`, computed by Postgres so replicas with different clocks agree.
- The cache stores the URL together with the moment it expires: `{"url": "...", "expiresAt": <epoch ms or null>}`. Every cache hit compares `expiresAt` with the current time, and an expired entry is deleted and treated as a miss, so the request falls through to Postgres (which refuses it). Without this, a cached link would keep redirecting for up to the cache's 1 hour TTL after it expired.
- Entries written before this format existed are plain URLs. They are read as "never expires", so a deploy needs no cache flush.
- Two safeguards, so neither has to be perfect alone: the check on read, and a Redis TTL of `min(1 hour, time left)` so Redis forgets the entry by itself on time. The check uses each replica's own clock against a time computed by the database, so a badly drifting clock could serve a link a little late; the TTL is counted down by Redis's single clock, which bounds that error. A link with under a second left is not cached at all.
- **Alternative:** only one of the two. TTL alone has no format change; the check alone is exact to the millisecond but trusts every replica's clock.
- Expired and unknown codes both answer `404`. **Alternative:** `410 Gone` for expired, which is more accurate but reveals the code once existed.

## Protecting `/stats`

- `/stats/:code` uses the same Redis rate limiter as `/shorten`, with its own counter and a more generous limit (60 per window). It is still public: anyone with a code can read its count.

## Cleaning up expired links

- Expired links already stop redirecting, but their rows kept the alias taken and the space used. An hourly job on every replica deletes rows that expired more than 30 days ago (the grace period keeps click stats readable for a while).
- Deleted in batches of 1000 with `FOR UPDATE SKIP LOCKED`, so each lock is short and replicas running at once skip rows another one holds instead of waiting. Without batching, one huge `DELETE` could hold locks long enough to stall redirects.
- `003_index_expires_at.sql` adds a partial index (links that never expire are left out) so the job does not scan the whole table. It is created without `CONCURRENTLY` because migrations run in a transaction; on a very large live table that would block writes while it builds.
- **Alternative:** a single scheduled job instead of every replica (needs a lock or a separate container, but runs the query once). Or Postgres partitioning by expiry month, where cleanup is dropping a whole partition: much faster at scale, much more setup.

## Rejecting private and internal URLs

- `POST /shorten` refuses URLs whose host is `localhost`, a `.local` / `.internal` name, or an IP address in loopback, private, link-local (which includes the cloud metadata address `169.254.169.254`), multicast or reserved ranges, IPv4 or IPv6. The check is `isPrivateTarget` in `src/lib/validateUrl.ts`.
- It looks at the hostname **after** Node's URL parser has normalized it, so `http://2130706433`, `http://0x7f.1`, `http://127.1` and `http://0177.0.0.1` are all seen as `127.0.0.1`. `net.BlockList` also matches an IPv4 address hidden inside IPv6 (`::ffff:127.0.0.1`).
- It fails closed: a URL that cannot be parsed counts as blocked.
- **Why it matters even though the app never fetches these URLs:** a redirect is followed by the visitor's browser, not the server, so today a link to `http://localhost` can only point a visitor at their own machine or router. The check stops the shortener lending its trusted domain to links that aim at someone's internal network. It is also the first layer you need before ever adding a feature where the server fetches the target (link previews, liveness checks).
- **What it does not catch:** there is no DNS lookup, so a public name that resolves to a private address (`127.0.0.1.nip.io`, or an attacker's own domain) passes. It also does not follow redirects, so a public URL that redirects to an internal one passes.
- **Alternative for real SSRF defense:** if the server ever fetches submitted URLs, resolve the name, check the resulting IP, and connect to *that* IP (otherwise DNS rebinding can swap the answer between check and fetch), refuse to follow redirects automatically, and ideally run the fetcher in a container with no route to the internal network.
- Not blocked: NAT64 addresses (`64:ff9b::/96`) and some rarely used reserved ranges. Both only matter on specific network setups.

