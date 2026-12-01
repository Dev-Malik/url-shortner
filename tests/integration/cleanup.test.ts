import { describe, it, expect } from "vitest"
import { randomUUID } from "node:crypto"
import { pool } from "../../src/db/pool.js"
import { deleteExpiredUrls } from "../../src/services/cleanupService.js"

const freshCode = () => `c${randomUUID().replaceAll("-", "").slice(0, 12)}`

async function insertWithExpiry(expiry: string | null): Promise<string> {
  const code = freshCode()
  await pool.query(
    "INSERT INTO urls (code, long_url, expires_at) VALUES ($1, 'https://example.com', CASE WHEN $2::text IS NULL THEN NULL ELSE now() - $2::interval END)",
    [code, expiry]
  )
  return code
}

async function exists(code: string): Promise<boolean> {
  const result = await pool.query("SELECT 1 FROM urls WHERE code = $1", [code])
  return result.rowCount === 1
}

describe("deleteExpiredUrls", () => {
  it("deletes links that expired long ago and keeps everything else", async () => {
    const longGone = await insertWithExpiry("31 days")
    const recentlyExpired = await insertWithExpiry("1 day")
    const neverExpires = await insertWithExpiry(null)
    const stillValid = freshCode()
    await pool.query("INSERT INTO urls (code, long_url, expires_at) VALUES ($1, 'https://example.com', now() + interval '1 day')", [stillValid])

    await deleteExpiredUrls()

    expect(await exists(longGone)).toBe(false)
    expect(await exists(recentlyExpired)).toBe(true)
    expect(await exists(neverExpires)).toBe(true)
    expect(await exists(stillValid)).toBe(true)
  })

  it("frees the alias of a deleted link", async () => {
    const code = await insertWithExpiry("40 days")

    await deleteExpiredUrls()

    await expect(
      pool.query("INSERT INTO urls (code, long_url) VALUES ($1, 'https://example.com/new')", [code])
    ).resolves.toBeDefined()
  })

  it("handles more rows than one batch, with several cleanups running at once", async () => {
    const codes = Array.from({ length: 2500 }, freshCode)
    await pool.query(
      "INSERT INTO urls (code, long_url, expires_at) SELECT c, 'https://example.com', now() - interval '60 days' FROM unnest($1::text[]) AS c",
      [codes]
    )

    await Promise.all([deleteExpiredUrls(), deleteExpiredUrls(), deleteExpiredUrls()])

    const left = await pool.query("SELECT count(*) FROM urls WHERE code = ANY($1)", [codes])
    expect(Number(left.rows[0].count)).toBe(0)
  })

  it("returns how many it deleted", async () => {
    await insertWithExpiry("50 days")
    await insertWithExpiry("50 days")

    const deleted = await deleteExpiredUrls()

    expect(deleted).toBeGreaterThanOrEqual(2)
  })
})
