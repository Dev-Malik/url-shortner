// GET /stats/:code - how many times a short link has been followed.
import type { FastifyInstance } from "fastify"
import { getClickStats } from "../services/analyticsService.js"
import { CODE_PATTERN } from "./redirect.js"
import { config } from "../config.js"
import { rateLimit } from "../middleware/rateLimit.js"

export async function statsRoutes(app: FastifyInstance) {
  const limiter = rateLimit({
    name: "stats",
    limit: config.RATE_LIMIT_STATS_MAX,
    windowSeconds: config.RATE_LIMIT_WINDOW_SECONDS,
  })

  app.get<{ Params: { code: string } }>("/stats/:code", { preHandler: limiter }, async (request, reply) => {
    const { code } = request.params

    const stats = CODE_PATTERN.test(code) ? await getClickStats(code) : null
    if (!stats) {
      return reply.status(404).send({ error: "Not found" })
    }
    return stats
  })
}
