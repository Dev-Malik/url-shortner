import {describe, it, expect, vi, afterEach} from "vitest"
import {buildApp} from "../../src/app.js"
import {pool} from "../../src/db/pool.js"
import {markShuttingDown} from "../../src/lib/lifecycle.js"

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  markShuttingDown(false)
})

describe("GET /health", () => {
  it("returns 200 and status ok", async () => {
    const app = buildApp()

    const response = await app.inject({ method: "GET", url: "/health" })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: "ok" })

    await app.close()
  })

  it("/health/live answers ok even when Postgres is down", async () => {
    vi.spyOn(pool, "query").mockRejectedValue(new Error("Postgres is down") as never)
    const app = buildApp()

    const response = await app.inject({ method: "GET", url: "/health/live" })

    expect(response.statusCode).toBe(200)

    await app.close()
  })
})

describe("GET /health/ready", () => {
  it("returns 200 when Postgres answers", async () => {
    const app = buildApp()

    const response = await app.inject({ method: "GET", url: "/health/ready" })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: "ready" })

    await app.close()
  })

  it("returns 503 when Postgres is down", async () => {
    vi.spyOn(pool, "query").mockRejectedValue(new Error("Postgres is down") as never)
    const app = buildApp()

    const response = await app.inject({ method: "GET", url: "/health/ready" })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({ status: "postgres_unavailable" })

    await app.close()
  })

  it("returns 503 when Postgres hangs instead of failing", async () => {
    vi.spyOn(pool, "query").mockImplementation((() => new Promise(() => {})) as never)
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const app = buildApp()

    const pending = app.inject({ method: "GET", url: "/health/ready" })
    await vi.advanceTimersByTimeAsync(1000)
    const response = await pending

    expect(response.statusCode).toBe(503)

    await app.close()
  })

  it("returns 503 once the process is shutting down", async () => {
    markShuttingDown()
    const app = buildApp()

    const response = await app.inject({ method: "GET", url: "/health/ready" })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({ status: "shutting_down" })

    await app.close()
  })
})
