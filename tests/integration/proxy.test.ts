import {describe, it, expect} from "vitest"
import {buildApp} from "../../src/app.js"

// app.inject connects from 127.0.0.1, which plays the part of nginx here.
async function ipSeenBy(trustProxy: boolean | string[], forwardedFor: string) {
  const app = buildApp({ trustProxy })
  app.get("/whoami", async (request) => ({ ip: request.ip, id: request.id }))

  const response = await app.inject({
    method: "GET",
    url: "/whoami",
    headers: { "x-forwarded-for": forwardedFor, "x-request-id": "abc-123" },
  })
  await app.close()
  return response.json<{ ip: string; id: string }>()
}

describe("behind a proxy", () => {
  it("uses the visitor's address when the caller is a trusted proxy", async () => {
    const seen = await ipSeenBy(["127.0.0.1"], "203.0.113.7")

    expect(seen.ip).toBe("203.0.113.7")
  })

  it("ignores X-Forwarded-For from a caller that is not trusted", async () => {
    const seen = await ipSeenBy(false, "203.0.113.7")

    expect(seen.ip).toBe("127.0.0.1")
  })

  it("reuses the request id the proxy sent", async () => {
    const seen = await ipSeenBy(["127.0.0.1"], "203.0.113.7")

    expect(seen.id).toBe("abc-123")
  })
})
