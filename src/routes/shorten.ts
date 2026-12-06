import type { FastifyInstance } from "fastify";
import {z} from "zod"
import { config } from "../config.js";
import { createShortUrl } from "../services/urlService.js";
import { rateLimit } from "../middleware/rateLimit.js";
import { AliasTakenError } from "../lib/errors.js";
import { isPrivateTarget } from "../lib/validateUrl.js";

const MAX_EXPIRY_SECONDS = 365 * 24 * 60 * 60

// Words that already mean something to this app, so an alias with one of them could never work.
const RESERVED_ALIASES = new Set(["health", "stats", "shorten"])

const bodySchema = z.object({
    url: z.url({protocol: /^https?$/}).max(2048),
    alias: z.string().regex(/^[0-9A-Za-z]{3,32}$/).optional(),
    expiresInSeconds: z.number().int().min(1).max(MAX_EXPIRY_SECONDS).optional(),
})

export async function shortenRoutes(app: FastifyInstance) {
  const limiter = rateLimit({
    name: "shorten",
    limit: config.RATE_LIMIT_SHORTEN_MAX,
    windowSeconds: config.RATE_LIMIT_WINDOW_SECONDS,
  })

  app.post("/shorten", { preHandler: limiter }, async (request, reply) => {
    const parsed = bodySchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.status(400).send({
        error: "Invalid request. url must start with http:// or https:// (max 2048 characters), alias must be 3-32 letters or digits, expiresInSeconds must be a whole number up to one year.",
      })
    }

    const { url, alias, expiresInSeconds } = parsed.data
    if (isPrivateTarget(url)) {
      return reply.status(400).send({ error: "That URL points to a private or internal address." })
    }
    if (alias && RESERVED_ALIASES.has(alias.toLowerCase())) {
      return reply.status(400).send({ error: "That alias is reserved. Please choose another." })
    }

    try {
      const code = await createShortUrl(url, { alias, expiresInSeconds })
      return reply.status(201).send({ code, shortUrl: `${config.PUBLIC_BASE_URL}/${code}` })
    } catch (err) {
      if (err instanceof AliasTakenError) {
        return reply.status(409).send({ error: "That alias is already taken." })
      }
      throw err
    }
  })
}
