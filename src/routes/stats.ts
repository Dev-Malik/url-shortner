// GET /stats/:code - how many times a short link has been followed.
import type { FastifyInstance } from "fastify"
import { getClickStats } from "../services/analyticsService.js"
import { CODE_PATTERN } from "./redirect.js"

export async function statsRoutes(app: FastifyInstance) {
  app.get<{ Params: { code: string } }>("/stats/:code", async (request, reply) => {
    const { code } = request.params

    const stats = CODE_PATTERN.test(code) ? await getClickStats(code) : null
    if (!stats) {
      return reply.status(404).send({ error: "Not found" })
    }
    return stats
  })
}
