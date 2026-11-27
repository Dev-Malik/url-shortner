// Redis client and cache-aside helpers (get/set with TTL).
import { Redis } from "ioredis"
import { config } from "../config.js"

const URL_TTL_SECONDS = 60 * 60

export const redis = new Redis(config.REDIS_URL, {
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  commandTimeout: 200,
})


redis.on("error", (err: NodeJS.ErrnoException) => {
  console.warn(`[redis] ${err.code ?? err.message ?? err.name}`)
})

export async function getCachedUrl(code: string): Promise<string | null> {
  try {
    return await redis.get(`url:${code}`)
  } catch {
    return null
  }
}

export async function setCachedUrl(code: string, longUrl: string): Promise<void> {
  try {
    await redis.set(`url:${code}`, longUrl, "EX", URL_TTL_SECONDS)
  } catch {
    
  }
}
