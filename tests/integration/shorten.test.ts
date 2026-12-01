import { describe, it, expect } from "vitest"
import { randomUUID } from "node:crypto"
import { buildApp } from "../../src/app.js"
import { config } from "../../src/config.js"
import { pool } from "../../src/db/pool.js"
import { redis } from "../../src/cache/redis.js"

// The dev database keeps rows between runs, so aliases must be new every time.
const freshAlias = () => `t${randomUUID().replaceAll("-", "").slice(0, 12)}`

async function shorten(app: ReturnType<typeof buildApp>, payload: object) {
  return app.inject({ method: "POST", url: "/shorten", payload })
}

describe("POST /shorten", () => {
  it("creates a short url", async () => {
    const app = buildApp()

    const response = await app.inject({
      method: "POST",
      url: "/shorten",
      payload: { url: "https://example.com/hello" },
    })

    expect(response.statusCode).toBe(201)
    const body = response.json()
    expect(body.code).toMatch(/^[0-9A-Za-z]{7}$/)
    expect(body.shortUrl).toBe(`${config.PUBLIC_BASE_URL}/${body.code}`)

    await app.close()
  })

  it("rejects non-http urls", async () => {
    const app = buildApp()

    const response = await app.inject({
      method: "POST",
      url: "/shorten",
      payload: { url: "javascript:alert(1)" },
    })

    expect(response.statusCode).toBe(400)

    await app.close()
  })

  describe("custom aliases", () => {
    it("uses the alias as the code and redirects from it", async () => {
      const app = buildApp()
      const alias = freshAlias()

      const created = await shorten(app, { url: "https://example.com/alias", alias })
      const redirected = await app.inject({ method: "GET", url: `/${alias}` })

      expect(created.statusCode).toBe(201)
      expect(created.json().code).toBe(alias)
      expect(redirected.statusCode).toBe(302)
      expect(redirected.headers.location).toBe("https://example.com/alias")

      await app.close()
    })

    it("returns 409 when the alias is already taken, and keeps the first link", async () => {
      const app = buildApp()
      const alias = freshAlias()
      await shorten(app, { url: "https://example.com/first", alias })

      const second = await shorten(app, { url: "https://example.com/second", alias })
      const redirected = await app.inject({ method: "GET", url: `/${alias}` })

      expect(second.statusCode).toBe(409)
      expect(redirected.headers.location).toBe("https://example.com/first")

      await app.close()
    })

    it("only one of two simultaneous requests gets the alias", async () => {
      const app = buildApp()
      const alias = freshAlias()

      const results = await Promise.all([
        shorten(app, { url: "https://example.com/x", alias }),
        shorten(app, { url: "https://example.com/y", alias }),
      ])

      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409])

      await app.close()
    })

    it("rejects reserved words in any letter case", async () => {
      const app = buildApp()

      for (const alias of ["health", "stats", "Shorten"]) {
        const response = await shorten(app, { url: "https://example.com", alias })
        expect(response.statusCode).toBe(400)
      }

      await app.close()
    })

    it("rejects aliases that are too short or use other characters", async () => {
      const app = buildApp()

      for (const alias of ["ab", "my-link", "has space", "a".repeat(33)]) {
        const response = await shorten(app, { url: "https://example.com", alias })
        expect(response.statusCode).toBe(400)
      }

      await app.close()
    })
  })

  describe("expiry", () => {
    it("stores no expiry by default", async () => {
      const app = buildApp()

      const { code } = (await shorten(app, { url: "https://example.com/forever" })).json()
      const row = await pool.query("SELECT expires_at FROM urls WHERE code = $1", [code])

      expect(row.rows[0].expires_at).toBeNull()

      await app.close()
    })

    it("sets expires_at in the future when asked", async () => {
      const app = buildApp()

      const { code } = (await shorten(app, { url: "https://example.com/temp", expiresInSeconds: 120 })).json()
      const row = await pool.query(
        "SELECT EXTRACT(EPOCH FROM (expires_at - now())) AS left FROM urls WHERE code = $1",
        [code]
      )

      expect(Number(row.rows[0].left)).toBeGreaterThan(100)
      expect(Number(row.rows[0].left)).toBeLessThanOrEqual(120)

      await app.close()
    })

    it("rejects zero, negative, fractional and over-a-year expiries", async () => {
      const app = buildApp()

      for (const expiresInSeconds of [0, -5, 1.5, 365 * 24 * 60 * 60 + 1]) {
        const response = await shorten(app, { url: "https://example.com", expiresInSeconds })
        expect(response.statusCode).toBe(400)
      }

      await app.close()
    })

    it("answers 404 once a link has expired", async () => {
      const app = buildApp()
      const { code } = (await shorten(app, { url: "https://example.com/gone", expiresInSeconds: 60 })).json()
      await pool.query("UPDATE urls SET expires_at = now() - interval '1 second' WHERE code = $1", [code])
      await redis.del(`url:${code}`)

      const response = await app.inject({ method: "GET", url: `/${code}` })

      expect(response.statusCode).toBe(404)

      await app.close()
    })

    it("remembers in the cache when a link expires", async () => {
      const app = buildApp()
      const { code } = (await shorten(app, { url: "https://example.com/short-lived", expiresInSeconds: 30 })).json()

      await app.inject({ method: "GET", url: `/${code}` })
      const cached = JSON.parse((await redis.get(`url:${code}`))!)

      expect(cached.url).toBe("https://example.com/short-lived")
      expect(cached.expiresAt).toBeGreaterThan(Date.now())
      expect(cached.expiresAt).toBeLessThanOrEqual(Date.now() + 30_000)

      await app.close()
    })

    it("makes Redis forget a cached link when the link expires", async () => {
      const app = buildApp()
      const { code } = (await shorten(app, { url: "https://example.com/ttl", expiresInSeconds: 30 })).json()

      await app.inject({ method: "GET", url: `/${code}` })
      const ttl = await redis.ttl(`url:${code}`)

      expect(ttl).toBeGreaterThan(0)
      expect(ttl).toBeLessThanOrEqual(30)

      await app.close()
    })

    it("caches a link with no expiry as never expiring", async () => {
      const app = buildApp()
      const { code } = (await shorten(app, { url: "https://example.com/long-lived" })).json()

      await app.inject({ method: "GET", url: `/${code}` })
      const cached = JSON.parse((await redis.get(`url:${code}`))!)

      expect(cached.expiresAt).toBeNull()

      await app.close()
    })

    it("does not serve a cached link once its expiry time has passed", async () => {
      const app = buildApp()
      const { code } = (await shorten(app, { url: "https://example.com/was-cached", expiresInSeconds: 60 })).json()
      await app.inject({ method: "GET", url: `/${code}` })
      // What the cache and database hold after the 60 seconds have gone by, without waiting for them.
      await pool.query("UPDATE urls SET expires_at = now() - interval '1 second' WHERE code = $1", [code])
      await redis.set(`url:${code}`, JSON.stringify({ url: "https://example.com/was-cached", expiresAt: Date.now() - 1000 }), "EX", 3600)

      const response = await app.inject({ method: "GET", url: `/${code}` })

      expect(response.statusCode).toBe(404)
      expect(await redis.get(`url:${code}`)).toBeNull()

      await app.close()
    })

    it("still serves cache entries written in the old plain-URL format", async () => {
      const app = buildApp()
      const code = freshAlias()
      await redis.set(`url:${code}`, "https://example.com/legacy", "EX", 60)

      const response = await app.inject({ method: "GET", url: `/${code}` })

      expect(response.statusCode).toBe(302)
      expect(response.headers.location).toBe("https://example.com/legacy")

      await redis.del(`url:${code}`)
      await app.close()
    })
  })
})
