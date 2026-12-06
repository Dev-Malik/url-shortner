// GET /:code - look up the code (cache first, then Postgres), respond with a redirect (301 or 302), record a click.
import type { FastifyInstance } from "fastify"
import { resolveCode } from "../services/urlService.js"
import { recordClick } from "../services/analyticsService.js"
import { config } from "../config.js"

export const CODE_PATTERN = /^[0-9A-Za-z]{1,32}$/

export async function redirectRoutes(app: FastifyInstance) {
  app.get<{ Params: { code: string } }>("/:code", async (request, reply) => {
    const { code } = request.params

    if (!CODE_PATTERN.test(code)) {
      return reply.status(404).send({ error: "Not found" })
    }

    const longUrl = await resolveCode(code)
    if (!longUrl) {
      return reply.status(404).send({ error: "Not found" })
    }

    // Not awaited: counting must never delay the redirect (recordClick swallows its own errors).
    if (config.CLICK_COUNTING_ENABLED) void recordClick(code)
    return reply.redirect(longUrl, 302)
  })
}