/**
 * Read-only mail_log aggregate counts (SEC-2026-001 / CNIL evidence).
 *
 *   DATABASE_URL='postgresql://…' bun run scripts/security/mail-log-counts.ts
 *
 * Prints COUNTS AND TIMESTAMPS ONLY: no recipient address, no subject, no body,
 * no link and no token ever reaches the output — only grouped counts, the
 * oldest/newest row timestamps, and how many rows still carry a `token=` string
 * in their body (a number, not the content).
 *
 * Read-only: one SELECT, no write, no purge. It does NOT check
 * MAIL_LOG_PURGE_ENABLED because it deletes nothing. Does NOT load .env —
 * DATABASE_URL must be passed explicitly, and it must be a postgres URL.
 */
import { sql } from "../../src/db";

const url = process.env.DATABASE_URL ?? "";
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.error("Refusing: set DATABASE_URL explicitly for the database you intend to read.");
  process.exit(2);
}

const totalsRows = (await sql()`
  SELECT
    count(*)::int AS total,
    count(*) FILTER (WHERE created_at >= NOW() - interval '30 days')::int AS within_30d,
    count(*) FILTER (WHERE created_at <  NOW() - interval '30 days')::int AS older_than_30d,
    count(*) FILTER (WHERE body ~* 'token=')::int AS rows_with_token_link,
    min(created_at) AS oldest,
    max(created_at) AS newest
  FROM mail_log
`) as unknown as {
  total: number;
  within_30d: number;
  older_than_30d: number;
  rows_with_token_link: number;
  oldest: string | Date | null;
  newest: string | Date | null;
}[];

const byMode = (await sql()`
  SELECT mode, count(*)::int AS n FROM mail_log GROUP BY mode ORDER BY mode
`) as unknown as { mode: string; n: number }[];

const byStatus = (await sql()`
  SELECT coalesce(status, '(null)') AS status, count(*)::int AS n
  FROM mail_log GROUP BY coalesce(status, '(null)') ORDER BY 1
`) as unknown as { status: string; n: number }[];

const t = totalsRows[0];
console.log(
  JSON.stringify(
    {
      mail_log: {
        total: Number(t?.total ?? 0),
        within_30d: Number(t?.within_30d ?? 0),
        older_than_30d: Number(t?.older_than_30d ?? 0),
        rows_with_token_link: Number(t?.rows_with_token_link ?? 0),
        oldest: t?.oldest ? String(t.oldest) : null,
        newest: t?.newest ? String(t.newest) : null,
        by_mode: byMode.map((r) => ({ mode: r.mode, count: Number(r.n) })),
        by_status: byStatus.map((r) => ({ status: r.status, count: Number(r.n) })),
      },
    },
    null,
    2,
  ),
);
