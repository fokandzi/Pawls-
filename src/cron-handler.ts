// Scheduled-trigger endpoints — wired into serve.ts AND vercel-entry.ts BEFORE
// the TanStack SSR handler, same pattern as the auth handlers.
//
// /api/cron/purge-mail-log : runs the 30-day mail_log retention sweep.
//   Fail-closed: answers 503 while CRON_SECRET is unset (nothing runs), 401 for
//   a wrong/missing bearer, 503 { error: "purge disabled" } while
//   MAIL_LOG_PURGE_ENABLED is not "1" (default: off), 200 { ok, deleted } on
//   success. Vercel Cron sends `Authorization: Bearer $CRON_SECRET`
//   automatically; any scheduler can.
//   GATE: this endpoint — and therefore the daily Vercel cron that calls it —
//   deletes nothing unless MAIL_LOG_PURGE_ENABLED=1. The 264 existing rows are
//   SEC-2026-001 / CNIL evidence.
import { createHash, timingSafeEqual } from "node:crypto";
import { mailLogPurgeEnabled, purgeMailLog } from "./lib/auth/mailer";

const NO_STORE = "no-store, max-age=0, must-revalidate";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": NO_STORE },
  });
}

function secretMatches(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function handleCron(request: Request): Promise<Response> {
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return jsonResponse({ error: "Bad request" }, 400);
  }
  if (pathname !== "/api/cron/purge-mail-log") return jsonResponse({ error: "Not found" }, 404);
  if (request.method !== "GET" && request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected) {
    // Fail closed: without a configured secret the endpoint does nothing.
    return jsonResponse({ error: "cron not configured" }, 503);
  }
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given || !secretMatches(given, expected)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  // Off by default: an authenticated trigger still deletes nothing until the
  // environment explicitly opts in. The secret check comes first so an
  // unauthenticated caller learns nothing about this switch.
  if (!mailLogPurgeEnabled()) {
    return jsonResponse({ ok: false, error: "purge disabled", deleted: 0 }, 503);
  }
  const deleted = await purgeMailLog();
  console.log(`[cron] mail_log retention sweep: deleted=${deleted}`);
  return jsonResponse({ ok: true, deleted });
}
