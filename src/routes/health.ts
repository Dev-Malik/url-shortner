// GET /health and /health/live - the process is up. GET /health/ready - it can serve traffic right now.
// Readiness needs Postgres (every redirect does). Redis is deliberately left out: we fail open without it.
import type { FastifyInstance } from "fastify"
import { pool } from "../db/pool.js"
import { isShuttingDown } from "../lib/lifecycle.js"

const READY_CHECK_TIMEOUT_MS = 1000

async function postgresReachable(): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  // pg has no query timeout by default, so a hung database would hang the health check too.
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), READY_CHECK_TIMEOUT_MS)
  })
  try {
    await Promise.race([pool.query("SELECT 1"), timeout])
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export async function healthRoutes(app: FastifyInstance) {
  const live = async () => ({ status: "ok" })
  app.get("/health", live)
  app.get("/health/live", live)

  app.get("/health/ready", async (_request, reply) => {
    if (isShuttingDown()) return reply.status(503).send({ status: "shutting_down" })
    if (!(await postgresReachable())) return reply.status(503).send({ status: "postgres_unavailable" })
    return { status: "ready" }
  })
}
