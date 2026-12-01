// Entry point: loads config, connects Postgres + Redis, starts listening, handles graceful shutdown.
import { buildApp } from "./app.js"
import { config } from "./config.js"
import { pool } from "./db/pool.js"
import { redis } from "./cache/redis.js"
import { flushClicks } from "./services/analyticsService.js"
import { deleteExpiredUrls } from "./services/cleanupService.js"
import { isShuttingDown, markShuttingDown } from "./lib/lifecycle.js"

// Docker sends SIGKILL after 10s, so give up a little earlier and exit on our own terms.
const SHUTDOWN_TIMEOUT_MS = 8000
const CLICK_FLUSH_INTERVAL_MS = 10_000
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000

const app = buildApp()

// Every replica runs this. Overlapping runs are fine: flushClicks never hands the same clicks to two callers.
const flushTimer = setInterval(() => {
  void flushClicks().catch((err) => app.log.warn(err, "click flush failed"))
}, CLICK_FLUSH_INTERVAL_MS)
flushTimer.unref()

// Also runs on every replica; deleteExpiredUrls is built so they do not get in each other's way.
const cleanupTimer = setInterval(() => {
  void deleteExpiredUrls()
    .then((count) => count > 0 && app.log.info(`deleted ${count} expired links`))
    .catch((err) => app.log.warn(err, "expired link cleanup failed"))
}, CLEANUP_INTERVAL_MS)
cleanupTimer.unref()

// Docker stops a container by sending SIGTERM and waits ~10s before killing it.
// Finish in-flight requests and close connections cleanly instead of being killed mid-request.
async function shutdown(signal: string) {
  if (isShuttingDown()) return
  markShuttingDown()
  setTimeout(() => {
    app.log.error("shutdown timed out, forcing exit")
    process.exit(1)
  }, SHUTDOWN_TIMEOUT_MS).unref()
  app.log.info(`${signal} received, shutting down`)
  try {
    clearInterval(flushTimer)
    clearInterval(cleanupTimer)
    await app.close()
    // Last chance to save clicks still sitting in Redis before this replica goes away.
    await flushClicks().catch((err) => app.log.error(err, "final click flush failed"))
    await pool.end()
    redis.disconnect()
    process.exit(0)
  } catch (err) {
    app.log.error(err)
    process.exit(1)
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"))
process.on("SIGINT", () => void shutdown("SIGINT"))

try {
  await app.listen({ port: config.PORT, host: "0.0.0.0" })
} catch (err) {
  app.log.error(err)
  process.exit(1)
}
