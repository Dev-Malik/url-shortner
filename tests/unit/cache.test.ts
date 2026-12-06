import { describe, it, expect, vi, afterEach } from "vitest"
import { redis, getCachedUrl, setCachedUrl } from "../../src/cache/redis.js"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("cache helpers when Redis is unavailable", () => {
  it("getCachedUrl returns null instead of throwing", async () => {
    vi.spyOn(redis, "get").mockRejectedValue(new Error("Redis is down"))

    await expect(getCachedUrl("abc123")).resolves.toBeNull()
  })

  it("setCachedUrl does not throw", async () => {
    vi.spyOn(redis, "set").mockRejectedValue(new Error("Redis is down"))

    await expect(setCachedUrl("abc123", "https://example.com")).resolves.toBeUndefined()
  })

  it("setCachedUrl stores the url with its expiry and the normal one hour TTL when it never expires", async () => {
    const set = vi.spyOn(redis, "set").mockResolvedValue("OK")

    await setCachedUrl("abc123", "https://example.com")

    expect(set).toHaveBeenCalledWith(
      "url:abc123",
      JSON.stringify({ url: "https://example.com", expiresAt: null }),
      "EX",
      3600
    )
  })

  it("setCachedUrl never lets Redis keep a link longer than it has left", async () => {
    const set = vi.spyOn(redis, "set").mockResolvedValue("OK")
    const expiresAt = Date.now() + 30_000

    await setCachedUrl("abc123", "https://example.com", expiresAt)

    // The spy is typed from set's shortest overload, so read the arguments as plain values.
    const args = set.mock.calls[0] as unknown[]
    const ttl = args[3] as number
    expect(ttl).toBeGreaterThanOrEqual(29)
    expect(ttl).toBeLessThanOrEqual(30)
    expect(args[1]).toBe(JSON.stringify({ url: "https://example.com", expiresAt }))
  })

  it("setCachedUrl skips a link with under a second left", async () => {
    const set = vi.spyOn(redis, "set").mockResolvedValue("OK")

    await setCachedUrl("abc123", "https://example.com", Date.now() + 500)

    expect(set).not.toHaveBeenCalled()
  })
})

describe("getCachedUrl and expiry", () => {
  const entry = (expiresAt: number | null) => JSON.stringify({ url: "https://example.com", expiresAt })

  it("returns the url while it has not expired", async () => {
    vi.spyOn(redis, "get").mockResolvedValue(entry(Date.now() + 60_000))

    await expect(getCachedUrl("abc123")).resolves.toBe("https://example.com")
  })

  it("returns the url when it never expires", async () => {
    vi.spyOn(redis, "get").mockResolvedValue(entry(null))

    await expect(getCachedUrl("abc123")).resolves.toBe("https://example.com")
  })

  it("returns null and removes the entry once it has expired", async () => {
    vi.spyOn(redis, "get").mockResolvedValue(entry(Date.now() - 1))
    const del = vi.spyOn(redis, "del").mockResolvedValue(1)

    await expect(getCachedUrl("abc123")).resolves.toBeNull()
    expect(del).toHaveBeenCalledWith("url:abc123")
  })

  it("reads an old plain-text entry as a link that never expires", async () => {
    vi.spyOn(redis, "get").mockResolvedValue("https://example.com")

    await expect(getCachedUrl("abc123")).resolves.toBe("https://example.com")
  })

  it("treats an unreadable entry as a miss", async () => {
    vi.spyOn(redis, "get").mockResolvedValue("{not json")

    await expect(getCachedUrl("abc123")).resolves.toBeNull()
  })
})
