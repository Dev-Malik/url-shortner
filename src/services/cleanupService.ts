// Deletes links that expired a long time ago. Expired links already stop redirecting; this frees the space and their aliases.
import { pool } from "../db/pool.js"

// Kept for a while after expiry so their click counts can still be read.
const GRACE_DAYS = 30
const BATCH_SIZE = 1000

// Safe to run on every replica at once: SKIP LOCKED means a row another replica is already deleting is skipped, not waited for.
// Deleting in small batches keeps each lock short, so redirects are never held up behind a huge delete.
export async function deleteExpiredUrls(): Promise<number> {
  let deleted = 0
  while (true) {
    const result = await pool.query(
      `DELETE FROM urls WHERE id IN (
         SELECT id FROM urls
         WHERE expires_at < now() - $1 * interval '1 day'
         ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED
       )`,
      [GRACE_DAYS, BATCH_SIZE]
    )
    deleted += result.rowCount ?? 0
    if ((result.rowCount ?? 0) < BATCH_SIZE) return deleted
  }
}
