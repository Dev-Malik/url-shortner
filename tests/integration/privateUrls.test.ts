import { describe, it, expect } from "vitest"
import { buildApp } from "../../src/app.js"
import { pool } from "../../src/db/pool.js"

describe("POST /shorten with private addresses", () => {
  it.each(["http://localhost:5432/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://2130706433/"])(
    "rejects %s with 400 and stores nothing",
    async (url) => {
      const app = buildApp()

      const response = await app.inject({ method: "POST", url: "/shorten", payload: { url } })

      expect(response.statusCode).toBe(400)
      expect(response.json().error).toMatch(/private or internal/)
      // Other test files insert rows at the same time, so look for this exact URL rather than counting the table.
      const stored = await pool.query("SELECT 1 FROM urls WHERE long_url = $1", [url])
      expect(stored.rowCount).toBe(0)

      await app.close()
    }
  )
})
