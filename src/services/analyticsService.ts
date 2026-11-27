// Records click events without slowing redirects: count in Redis, flush to Postgres in batches.
import { pool } from "../db/pool.js"
import { redis } from "../cache/redis.js"

const PENDING_SET = "clicks:pending"
const FLUSH_BATCH_SIZE = 500

const clickKey = (code: string) => `clicks:${code}`

// One counter per code, plus a set of codes that have unflushed clicks so the flusher knows where to look.
export async function recordClick(code: string): Promise<void> {
  try {
    await redis.multi().incr(clickKey(code)).sadd(PENDING_SET, code).exec()
  } catch {
    // A missed click is better than a slow or failed redirect.
  }
}

// Moves counted clicks from Redis into Postgres. Safe to run on every replica at once:
// SPOP hands each code to exactly one caller, and GETDEL reads and clears a counter in one step.
export async function flushClicks(): Promise<number> {
  let flushed = 0
  while (true) {
    const codes = await redis.spop(PENDING_SET, FLUSH_BATCH_SIZE)
    if (codes.length === 0) return flushed
    flushed += await writeBatch(codes)
  }
}

async function writeBatch(codes: string[]): Promise<number> {
  const replies = (await redis.pipeline(codes.map((code) => ["getdel", clickKey(code)])).exec()) ?? []
  const taken = codes
    .map((code, i) => ({ code, count: Number(replies[i]?.[1] ?? 0) }))
    .filter((entry) => entry.count > 0)
  if (taken.length === 0) return 0

  try {
    await pool.query(
      `UPDATE urls SET click_count = click_count + v.n
       FROM (SELECT unnest($1::text[]) AS code, unnest($2::bigint[]) AS n) AS v
       WHERE urls.code = v.code`,
      [taken.map((entry) => entry.code), taken.map((entry) => entry.count)]
    )
  } catch (err) {
    await putBack(taken)
    throw err
  }
  return taken.reduce((sum, entry) => sum + entry.count, 0)
}

// Postgres refused the batch, so return the counts to Redis for the next flush.
async function putBack(taken: { code: string; count: number }[]): Promise<void> {
  try {
    const pipeline = redis.pipeline()
    for (const { code, count } of taken) {
      pipeline.incrby(clickKey(code), count)
      pipeline.sadd(PENDING_SET, code)
    }
    await pipeline.exec()
  } catch {
    // Redis is gone too; these clicks are lost.
  }
}

// Stored clicks plus the ones still waiting in Redis.
export async function getClickStats(code: string): Promise<{ code: string; clicks: number } | null> {
  const result = await pool.query("SELECT click_count FROM urls WHERE code = $1", [code])
  const row = result.rows[0]
  if (!row) return null

  let pending = 0
  try {
    pending = Number(await redis.get(clickKey(code))) || 0
  } catch {
    // Redis is down: report what Postgres knows.
  }
  return { code, clicks: Number(row.click_count) + pending }
}
