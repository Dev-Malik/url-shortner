import { describe, it, expect, vi, afterEach, beforeAll } from "vitest"
import { buildApp } from "../../src/app.js"
import { pool } from "../../src/db/pool.js"
import { redis } from "../../src/cache/redis.js"
import { createShortUrl } from "../../src/services/urlService.js"
import { flushClicks, recordClick } from "../../src/services/analyticsService.js"

beforeAll(async () => {
  if (redis.status !== "ready") {
    await new Promise<void>((resolve) => redis.once("ready", () => resolve()))
  }
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function storedClicks(code: string): Promise<number> {
  const result = await pool.query("SELECT click_count FROM urls WHERE code = $1", [code])
  return Number(result.rows[0].click_count)
}

describe("recordClick", () => {
  it("counts in Redis and remembers the code needs flushing", async () => {
    const code = await createShortUrl("https://example.com/a")

    await recordClick(code)
    await recordClick(code)

    expect(await redis.get(`clicks:${code}`)).toBe("2")
    expect(await redis.sismember("clicks:pending", code)).toBe(1)
    expect(await storedClicks(code)).toBe(0)
  })

  it("does not throw when Redis fails", async () => {
    vi.spyOn(redis, "multi").mockImplementation(() => {
      throw new Error("Redis is down")
    })

    await expect(recordClick("whatever")).resolves.toBeUndefined()
  })
})

describe("flushClicks", () => {
  it("moves counted clicks into Postgres and clears Redis", async () => {
    const code = await createShortUrl("https://example.com/b")
    for (let i = 0; i < 5; i++) await recordClick(code)

    await flushClicks()

    expect(await storedClicks(code)).toBe(5)
    expect(await redis.get(`clicks:${code}`)).toBeNull()
  })

  it("adds to what is already stored", async () => {
    const code = await createShortUrl("https://example.com/c")
    await recordClick(code)
    await flushClicks()
    await recordClick(code)
    await recordClick(code)
    await flushClicks()

    expect(await storedClicks(code)).toBe(3)
  })

  it("does not double count when several flushes run at the same time", async () => {
    const code = await createShortUrl("https://example.com/d")
    for (let i = 0; i < 7; i++) await recordClick(code)

    await Promise.all([flushClicks(), flushClicks(), flushClicks()])

    expect(await storedClicks(code)).toBe(7)
  })

  it("keeps the clicks for the next flush when Postgres fails", async () => {
    const code = await createShortUrl("https://example.com/e")
    for (let i = 0; i < 4; i++) await recordClick(code)

    const query = vi.spyOn(pool, "query").mockRejectedValueOnce(new Error("Postgres is down") as never)
    await expect(flushClicks()).rejects.toThrow("Postgres is down")
    query.mockRestore()

    expect(await redis.get(`clicks:${code}`)).toBe("4")
    await flushClicks()
    expect(await storedClicks(code)).toBe(4)
  })
})

describe("click tracking through the app", () => {
  it("a redirect counts one click", async () => {
    const app = buildApp()
    const code = await createShortUrl("https://example.com/f")

    const response = await app.inject({ method: "GET", url: `/${code}` })

    expect(response.statusCode).toBe(302)
    await vi.waitFor(async () => expect(await redis.get(`clicks:${code}`)).toBe("1"))
    await app.close()
  })

  it("an unknown code counts nothing", async () => {
    const app = buildApp()

    await app.inject({ method: "GET", url: "/zzzzzzz" })

    expect(await redis.get("clicks:zzzzzzz")).toBeNull()
    await app.close()
  })

  it("GET /stats/:code adds waiting clicks to stored ones", async () => {
    const app = buildApp()
    const code = await createShortUrl("https://example.com/g")
    await recordClick(code)
    await recordClick(code)
    await flushClicks()
    await recordClick(code)

    const response = await app.inject({ method: "GET", url: `/stats/${code}` })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ code, clicks: 3 })
    await app.close()
  })

  it("GET /stats/:code is 404 for an unknown code", async () => {
    const app = buildApp()

    const response = await app.inject({ method: "GET", url: "/stats/zzzzzzz" })

    expect(response.statusCode).toBe(404)
    await app.close()
  })
})
