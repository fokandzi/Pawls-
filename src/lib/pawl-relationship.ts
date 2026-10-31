/**
 * Add a Pawl — the small part of friendship that messaging and safety depend on.
 *
 * These paths are older and more critical than the feature, so they must keep
 * working on a database where migration 013 has not run yet. Only "table does not
 * exist" (42P01) is treated as "no friendships": any other database error still
 * propagates, so a real outage is never reported as an empty result.
 */
import { sql } from "../db";

const q = sql();

export function isMissingTable(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === "42P01";
}

export async function activeFriendshipBetween(a: number, b: number): Promise<boolean> {
  try {
    const rows = await q`
      SELECT 1 FROM pawl_friendships
      WHERE user_low_id = LEAST(${a}::int, ${b}::int)
        AND user_high_id = GREATEST(${a}::int, ${b}::int)
        AND state = 'active'
      LIMIT 1
    `;
    return rows.length > 0;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

/** Users with an active friendship with `userId`. */
export async function friendIdsOf(userId: number): Promise<number[]> {
  try {
    const rows = await q`
      SELECT CASE WHEN user_low_id = ${userId} THEN user_high_id ELSE user_low_id END AS id
      FROM pawl_friendships
      WHERE state = 'active' AND (user_low_id = ${userId} OR user_high_id = ${userId})
    `;
    return (rows as any[]).map((r) => Number(r.id));
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

/**
 * A block ends the friendship; it does not pause it. The row is recorded as
 * removed by the blocker, so unblocking restores nothing, and the blocked person's
 * old access to the blocker's QR stays closed until the blocker issues a new one.
 *
 * Runs after the block row is written, because the blocks gates are what stop
 * contact and they must not depend on this table. A failure here therefore cannot
 * reopen contact while the block stands; unblockUser sweeps again before lifting
 * it, which also covers a confirmation that raced the block.
 */
export async function severFriendship(actorId: number, otherId: number): Promise<void> {
  try {
    await q`
      UPDATE pawl_friendships
      SET state = 'removed', removed_at = NOW(), removed_by_user_id = ${actorId}
      WHERE user_low_id = LEAST(${actorId}::int, ${otherId}::int)
        AND user_high_id = GREATEST(${actorId}::int, ${otherId}::int)
        AND state = 'active'
    `;
  } catch (err) {
    if (!isMissingTable(err)) throw err;
  }
}
