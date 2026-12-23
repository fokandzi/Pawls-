/**
 * mail_log retention sweep: delete delivery records older than N days
 * (default 30 — MAIL_LOG_RETENTION_DAYS in src/lib/auth/mailer.ts).
 * Idempotent; prints the deleted count only. Safe to schedule.
 *
 *   DATABASE_URL='postgresql://…' bun run scripts/security/purge-mail-log.ts [days]
 *
 * The same sweep runs in production without this script: once an hour from
 * sendMail (src/lib/auth/mailer.ts) and on the Vercel Cron trigger
 * GET /api/cron/purge-mail-log (Authorization: Bearer $CRON_SECRET).
 *
 * Guards:
 *  - refuses unless DATABASE_URL is a postgres URL (Bun auto-loads .env, so a
 *    missing variable is NOT proof of intent — the next guard is);
 *  - refuses the production endpoint unless PAWLS_ALLOW_PROD_PURGE=1 is set
 *    explicitly, so a stray shell with .env loaded cannot sweep production.
 */
import { purgeMailLog } from "../../src/lib/auth/mailer";

const PROD_ENDPOINT = "ep-square-flower-za91sk1e";

const url = process.env.DATABASE_URL ?? "";
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.error("Refusing: set DATABASE_URL explicitly for the database you intend to change.");
  process.exit(2);
}
let host = "";
try {
  host = new URL(url).hostname;
} catch {
  console.error("Refusing: DATABASE_URL is not a parseable URL.");
  process.exit(2);
}
if (host.includes(PROD_ENDPOINT) && process.env.PAWLS_ALLOW_PROD_PURGE !== "1") {
  console.error(
    "Refusing: DATABASE_URL points at the production endpoint. Set PAWLS_ALLOW_PROD_PURGE=1 to sweep production on purpose.",
  );
  process.exit(2);
}

const days = Number(process.argv[2] ?? 30);
const deleted = await purgeMailLog(Number.isFinite(days) ? days : 30);
console.log(JSON.stringify({ deleted }));
