// Business logic: create a short URL, resolve a code, handle custom aliases and expiry.
import { pool } from "../db/pool.js";
import { getCachedUrl, setCachedUrl } from "../cache/redis.js";
import { generateCode } from "./codeGenerator.js";
import { AliasTakenError } from "../lib/errors.js";

const MAX_ATTEMPTS = 5

interface CreateOptions {
    alias?: string
    expiresInSeconds?: number
}

export async function createShortUrl(longUrl: string, { alias, expiresInSeconds }: CreateOptions = {}): Promise<string> {
    const expiry = expiresInSeconds ?? null

    // A chosen alias gets exactly one try: if the database says it exists, someone else owns it.
    if (alias) {
        try {
            await insertUrl(alias, longUrl, expiry)
            return alias
        } catch (err) {
            if (isUniqueViolation(err)) throw new AliasTakenError(alias)
            throw err
        }
    }

    for(let attempt=0;attempt < MAX_ATTEMPTS; attempt++) {
        const code = generateCode()
        try {
            await insertUrl(code, longUrl, expiry)
            return code
        } catch (err) {
            if (isUniqueViolation(err)) continue
            throw err
        }
    }
    throw new Error("Could not generate a unique code")
}

// The database clock sets expires_at, so replicas with drifting clocks cannot disagree about it.
// A null expiry stays null: NULL * interval is NULL.
function insertUrl(code: string, longUrl: string, expiresInSeconds: number | null) {
    return pool.query(
        "INSERT INTO urls (code, long_url, expires_at) VALUES ($1, $2, now() + $3::int * interval '1 second')",
        [code, longUrl, expiresInSeconds]
    )
}

export async function resolveCode(code: string): Promise<string | null> {
  const cached = await getCachedUrl(code)
  if (cached) return cached

  const result = await pool.query(
    `SELECT long_url, EXTRACT(EPOCH FROM expires_at) * 1000 AS expires_at_ms
     FROM urls WHERE code = $1 AND (expires_at IS NULL OR expires_at > now())`,
    [code]
  )
  const row = result.rows[0]
  const longUrl: string | null = row?.long_url ?? null

  if (longUrl) await setCachedUrl(code, longUrl, row.expires_at_ms === null ? null : Math.floor(Number(row.expires_at_ms)))
  return longUrl
}

function isUniqueViolation(err: unknown): boolean {
    return typeof err === "object" && err !== null && "code" in err && err.code === "23505"
}
