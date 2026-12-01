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

// A cached link carries the moment it expires (epoch milliseconds, null = never), so a cache hit
// can be checked without asking Postgres.
interface CachedUrl {
  url: string
  expiresAt: number | null
}

export async function getCachedUrl(code: string): Promise<string | null> {
  try {
    const raw = await redis.get(`url:${code}`)
    if (!raw) return null

    const cached = parseCached(raw)
    if (cached.expiresAt !== null && cached.expiresAt <= Date.now()) {
      await redis.del(`url:${code}`)
      return null
    }
    return cached.url
  } catch {
    return null
  }
}

// Entries written before expiry existed are just the URL itself.
function parseCached(raw: string): CachedUrl {
  return raw.startsWith("{") ? JSON.parse(raw) : { url: raw, expiresAt: null }
}

export async function setCachedUrl(code: string, longUrl: string, expiresAt: number | null = null): Promise<void> {
  // Belt and braces: besides the check on read, Redis forgets the entry by itself when the link expires.
  const ttlSeconds =
    expiresAt === null ? URL_TTL_SECONDS : Math.min(URL_TTL_SECONDS, Math.floor((expiresAt - Date.now()) / 1000))
  if (ttlSeconds < 1) return

  try {
    const value: CachedUrl = { url: longUrl, expiresAt }
    await redis.set(`url:${code}`, JSON.stringify(value), "EX", ttlSeconds)
  } catch {
    
  }
}
