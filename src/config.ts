// Reads and validates environment variables (Zod) once, exports a typed config object.
import { z } from "zod"

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_BASE_URL: z.url(),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  // Comma-separated proxy addresses/CIDRs whose X-Forwarded-For we believe. Unset means trust nobody.
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((value) => (value ? value.split(",").map((part) => part.trim()).filter(Boolean) : false)),
  RATE_LIMIT_SHORTEN_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_STATS_MAX: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  // Turn off to measure what click counting costs on the redirect path ("true"/"false"). On by default.
  CLICK_COUNTING_ENABLED: z.stringbool().default(true),
})

export const config = envSchema.parse(process.env)