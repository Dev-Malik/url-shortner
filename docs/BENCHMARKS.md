# Benchmarks

## Redirect: Postgres only vs Redis cache-aside

**Test:** `k6 run load-tests/redirect.k6.js`, 50 virtual users for 20 seconds, all requesting the same short code (`GET /:code`, redirects not followed).

**Setup:** everything on one Mac mini (app, Postgres 17, Redis 7 in Docker, and k6), Fastify request logging enabled, single app instance.

| Metric | Postgres only | With Redis cache | Change |
|---|---|---|---|
| Throughput | 8,229 req/s | 10,105 req/s | +22.8% |
| avg latency | 6.02 ms | 4.90 ms | -18.6% |
| median | 5.69 ms | 4.47 ms | -21.4% |
| p(90) | 6.79 ms | 6.26 ms | -7.8% |
| p(95) | 7.55 ms | 6.91 ms | -8.5% |
| max | 41.3 ms | 54.7 ms | n/a (single outlier) |
| failed requests | 0.00% | 0.00% | |

## Notes and limits

- Each number is a **single run**. Small differences (especially p95 and max) are within normal run-to-run noise; repeat several times before drawing conclusions.
- The test requests **one hot key**. This is the best case for a cache. Real traffic spreads across many codes, so a mixed-key test is a TODO.
- The gain is modest because Postgres already serves an indexed single-row lookup in a few milliseconds from memory. With the database no longer the dominant cost, the remaining time is mostly the Node process, request logging, and k6 sharing the same machine.
- Next experiment: run two or more app instances behind nginx and see whether throughput scales.

## Redirect through nginx: replicas and click counting

**Test:** `load-tests/run-matrix.sh` (3 runs of each combination), `load-tests/redirect.k6.js`: 50 virtual users for 20 seconds, each request picks a **random one of 10,000 seeded codes** (`load-tests/seed.sh`), all through nginx on port 3001. Cache warmed by an unrecorded 10-second run first.

**Setup:** same single Mac for everything (k6, nginx, app replicas, Postgres, Redis), Docker, request logging on. The numbers are means of 3 runs.

| Replicas | Click counting | req/s (3 runs) | mean req/s | median | p95 | p99 |
|---|---|---|---|---|---|---|
| 1 | on | 2914 / 2826 / 2557 | 2,766 | 13.1 ms | 46.9 ms | 63.7 ms |
| 1 | off | 2844 / 3010 / 2724 | 2,859 | 11.7 ms | 45.2 ms | 63.1 ms |
| 3 | on | 5761 / 5892 / 5615 | 5,756 | 4.8 ms | 27.2 ms | 37.3 ms |
| 3 | off | 7719 / 5427 / 6780 | 6,642 | 4.1 ms | 25.2 ms | 33.4 ms |

0 failed requests in every run.

**What it shows**
- **Replicas scale:** 1 to 3 replicas gave about 2.1x throughput (2,766 to 5,756 req/s) and roughly a third of the median latency, with click counting on. Not a perfect 3x, because nginx, Redis and k6 share the machine.
- **Click counting is cheap:** about 3% with 1 replica, which is inside run-to-run noise. With 3 replicas the means differ by 13%, but one "off" run (7,719) is an outlier and the ranges overlap, so this does not prove a cost.
- **Lower than the old 10,105 req/s:** that earlier test used one instance, one hot key and no nginx. The extra nginx hop and Docker networking cost a lot per request.

**Limits**
- Everything shares one machine, so the ceiling may be the laptop's CPU rather than the design. CPU per container was **not** recorded during these runs, so "what breaks first" is still unanswered.
- All requests were cache hits after warm-up (`MISS_RATE` defaults to 0). 404 and cold-cache behavior are untested.
- `POST /shorten` is still untested. It is limited to 10 per minute per IP, so it needs the limit raised for a test.
