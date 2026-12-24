/**
 * Regression tests for the SEC-2026-001 mailer hotfix.
 *
 * Path 1 — redaction + fail-closed sending (no database needed: a mail_log
 * sink stands in for the table, fetch is stubbed):
 *   - no RESEND_API_KEY -> ok:false, visibly "unconfigured", NO test-mode dump;
 *     the console and the mail_log row carry no token, no link, no body;
 *   - RESEND_API_KEY set -> the message really goes to Resend, ok:true;
 *   - provider error / unreachable -> ok:false, never reported as sent;
 *   - a failing mail_log write never breaks a send.
 *
 * Path 2 — 30-day retention (in-process PGlite in the hermetic runner):
 *   - purgeMailLog(30) deletes rows older than 30 days and keeps fresh ones;
 *   - it is idempotent;
 *   - it is a no-op while MAIL_LOG_PURGE_ENABLED is unset (guard in depth);
 *   - the cron trigger is fail-closed without CRON_SECRET and runs with it.
 *
 * Runs in the standard hermetic suite: `bun run test:hermetic` (PGlite, no network).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "../../db";
import { handleCron } from "../../cron-handler";
import {
  MAIL_LOG_REDACTED_BODY,
  MAIL_LOG_RETENTION_DAYS,
  purgeMailLog,
  resetMailLogSweepThrottle,
  sendMail,
  setMailLogSink,
  verificationEmail,
  type MailLogEntry,
} from "./mailer";

// Conflict resolution (fix/mailer-on-launch-line): PR #41's MailLogRow is the
// launch line's MailLogEntry (same to/subject/body, plus status/error/provider_id
// from migration 007). A failed send is recorded as mode "prod" + status
// "failed" rather than mode "failed".
type MailLogRow = MailLogEntry;

// Database access goes through `sql()` from ../../db, which the hermetic runner
// redirects to the in-process PGlite database — never a network database.
const TOKEN = "tok_SECRET_abcdef123456";
const ADDRESS = "redact.probe@pawls.test";

function captureConsole<T>(fn: () => Promise<T>): Promise<{ result: T; out: string }> {
  const lines: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  const origWarn = console.warn;
  const push = (...args: unknown[]) => {
    lines.push(
      args
        .map((a) => {
          if (typeof a === "string") return a;
          try {
            return JSON.stringify(a);
          } catch {
            return String(a);
          }
        })
        .join(" "),
    );
  };
  console.log = push as typeof console.log;
  console.error = push as typeof console.error;
  console.warn = push as typeof console.warn;
  return fn()
    .then((result) => ({ result, out: lines.join("\n") }))
    .finally(() => {
      console.log = origLog;
      console.error = origErr;
      console.warn = origWarn;
    });
}

function assertRedacted(out: string, row: MailLogRow | undefined) {
  // Console: never the token, never the link, never the message body.
  expect(out).not.toContain(TOKEN);
  expect(out).not.toContain("token=");
  expect(out).not.toContain("http://");
  expect(out).not.toContain("https://");
  expect(out).not.toContain("Confirm your email");
  expect(out).not.toContain(ADDRESS);
  // mail_log row: fixed redaction marker only.
  expect(row).toBeDefined();
  expect(row!.body).toBe(MAIL_LOG_REDACTED_BODY);
  expect(row!.body).not.toContain(TOKEN);
  expect(row!.body).not.toContain("token=");
  expect(row!.body).not.toContain("http");
}

describe("mailer — redacted, fail-closed (no token/link/body in console or mail_log)", () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.RESEND_API_KEY;
  let rows: MailLogRow[];
  let fetchCalls: { url: string; body: string }[];

  beforeEach(() => {
    rows = [];
    fetchCalls = [];
    resetMailLogSweepThrottle();
    setMailLogSink((r) => {
      rows.push(r);
    });
    delete process.env.RESEND_API_KEY;
    globalThis.fetch = (async (input: any, init?: any) => {
      fetchCalls.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ id: "resend-id-1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    setMailLogSink(null);
    if (origKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = origKey;
  });

  test("no RESEND_API_KEY: fails visibly (ok:false, unconfigured), never sends, dumps nothing", async () => {
    const msg = verificationEmail(ADDRESS, TOKEN);
    const { result, out } = await captureConsole(() => sendMail(msg));
    expect(result.ok).toBe(false);
    expect(result.mode).toBe("unconfigured");
    expect(fetchCalls.length).toBe(0); // no provider call without a key
    expect(rows.length).toBe(1);
    expect(rows[0]!.mode).toBe("unconfigured");
    assertRedacted(out, rows[0]);
  });

  test("RESEND_API_KEY set: sends via Resend, ok:true, redacts console and mail_log", async () => {
    process.env.RESEND_API_KEY = "re_test_key_not_real";
    const msg = verificationEmail(ADDRESS, TOKEN);
    const { result, out } = await captureConsole(() => sendMail(msg));
    expect(result.ok).toBe(true);
    expect(result.mode).toBe("prod");
    expect(fetchCalls.length).toBe(1);
    expect(fetchCalls[0]!.url).toContain("api.resend.com");
    // The provider payload legitimately carries the link (that IS the email).
    expect(fetchCalls[0]!.body).toContain(TOKEN);
    expect(rows.length).toBe(1);
    expect(rows[0]!.mode).toBe("prod");
    assertRedacted(out, rows[0]);
  });

  test("provider error: ok:false (never reported as sent), row status failed, redacted", async () => {
    process.env.RESEND_API_KEY = "re_test_key_not_real";
    globalThis.fetch = (async () =>
      new Response("provider said: bad token " + TOKEN, { status: 500 })) as unknown as typeof fetch;
    const msg = verificationEmail(ADDRESS, TOKEN);
    const { result, out } = await captureConsole(() => sendMail(msg));
    expect(result.ok).toBe(false);
    expect(result.mode).toBe("prod");
    expect(rows.length).toBe(1);
    expect(rows[0]!.mode).toBe("prod");
    expect(rows[0]!.status).toBe("failed");
    assertRedacted(out, rows[0]);
  });

  test("provider unreachable: ok:false, row status failed, redacted", async () => {
    process.env.RESEND_API_KEY = "re_test_key_not_real";
    globalThis.fetch = (async () => {
      throw new Error("connect ECONNREFUSED " + ADDRESS + " " + TOKEN);
    }) as unknown as typeof fetch;
    const msg = verificationEmail(ADDRESS, TOKEN);
    const { result, out } = await captureConsole(() => sendMail(msg));
    expect(result.ok).toBe(false);
    expect(rows[0]!.mode).toBe("prod");
    expect(rows[0]!.status).toBe("failed");
    assertRedacted(out, rows[0]);
  });

  test("a failing mail_log write never breaks a send and never leaks", async () => {
    process.env.RESEND_API_KEY = "re_test_key_not_real";
    setMailLogSink(() => {
      throw new Error("mail_log down " + TOKEN);
    });
    const msg = verificationEmail(ADDRESS, TOKEN);
    const { result, out } = await captureConsole(() => sendMail(msg));
    expect(result.ok).toBe(true);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain("token=");
  });
});

describe("purgeMailLog — 30-day retention really deletes (isolated DB only)", () => {
  const PREFIX = "purge.probe.%@preview.pawls.test";

  const insertProbe = async (ageDays: number) => {
    const rows = (await sql()`
      INSERT INTO mail_log ("to", subject, body, mode, created_at)
      VALUES (${"purge.probe." + Math.random().toString(36).slice(2) + "@preview.pawls.test"},
              'purge probe', ${MAIL_LOG_REDACTED_BODY}, 'test', NOW() - make_interval(days => ${ageDays}::int))
      RETURNING id
    `) as unknown as { id: number }[];
    return Number(rows[0]!.id);
  };
  const countProbe = async () => {
    const rows = (await sql()`
      SELECT count(*)::int AS n FROM mail_log WHERE "to" LIKE ${PREFIX}
    `) as unknown as { n: number }[];
    return Number(rows[0]!.n);
  };
  const cleanupProbe = async () => {
    await sql()`DELETE FROM mail_log WHERE "to" LIKE ${PREFIX}`;
  };

  const withPurgeEnabled = async <T>(fn: () => Promise<T>): Promise<T> => {
    const orig = process.env.MAIL_LOG_PURGE_ENABLED;
    process.env.MAIL_LOG_PURGE_ENABLED = "1";
    try {
      return await fn();
    } finally {
      if (orig === undefined) delete process.env.MAIL_LOG_PURGE_ENABLED;
      else process.env.MAIL_LOG_PURGE_ENABLED = orig;
    }
  };

  test("direct purgeMailLog() is a no-op while MAIL_LOG_PURGE_ENABLED is unset", async () => {
    const orig = process.env.MAIL_LOG_PURGE_ENABLED;
    delete process.env.MAIL_LOG_PURGE_ENABLED;
    try {
      await cleanupProbe();
      await insertProbe(50);
      expect(await purgeMailLog(MAIL_LOG_RETENTION_DAYS)).toBe(0);
      expect(await countProbe()).toBe(1); // the backdated row is still there
    } finally {
      await cleanupProbe();
      if (orig !== undefined) process.env.MAIL_LOG_PURGE_ENABLED = orig;
    }
  });

  test("deletes rows older than 30 days, keeps fresh rows, is idempotent", async () => {
    await cleanupProbe();
    await insertProbe(45);
    await insertProbe(40);
    await insertProbe(1);
    expect(await countProbe()).toBe(3);

    const deleted = await withPurgeEnabled(() => purgeMailLog(MAIL_LOG_RETENTION_DAYS));
    expect(deleted).toBeGreaterThanOrEqual(2);
    expect(await countProbe()).toBe(1); // only the fresh row survived

    // Idempotent: a second sweep leaves the fresh row alone.
    await withPurgeEnabled(() => purgeMailLog(MAIL_LOG_RETENTION_DAYS));
    expect(await countProbe()).toBe(1);

    await cleanupProbe();
    expect(await countProbe()).toBe(0);
  });

  test("cron trigger is fail-closed without CRON_SECRET, refuses a wrong secret", async () => {
    const origSecret = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    try {
      const req = new Request("http://127.0.0.1:3999/api/cron/purge-mail-log", {
        headers: { Authorization: "Bearer anything" },
      });
      const res = await handleCron(req);
      expect(res.status).toBe(503); // not configured -> nothing runs

      process.env.CRON_SECRET = "cron-secret-for-test";
      const bad = await handleCron(
        new Request("http://127.0.0.1:3999/api/cron/purge-mail-log", {
          headers: { Authorization: "Bearer wrong" },
        }),
      );
      expect(bad.status).toBe(401);
      const noHeader = await handleCron(new Request("http://127.0.0.1:3999/api/cron/purge-mail-log"));
      expect(noHeader.status).toBe(401);
    } finally {
      if (origSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = origSecret;
    }
  });

  test("purge OFF by default: an authenticated cron trigger keeps backdated rows", async () => {
    const origSecret = process.env.CRON_SECRET;
    const origEnabled = process.env.MAIL_LOG_PURGE_ENABLED;
    process.env.CRON_SECRET = "cron-secret-for-test";
    delete process.env.MAIL_LOG_PURGE_ENABLED;
    try {
      await cleanupProbe();
      await insertProbe(50);
      const res = await handleCron(
        new Request("http://127.0.0.1:3999/api/cron/purge-mail-log", {
          headers: { Authorization: "Bearer cron-secret-for-test" },
        }),
      );
      expect(res.status).toBe(503); // disabled by default
      expect(await countProbe()).toBe(1); // the backdated row is still there
    } finally {
      await cleanupProbe();
      if (origSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = origSecret;
      if (origEnabled === undefined) delete process.env.MAIL_LOG_PURGE_ENABLED;
      else process.env.MAIL_LOG_PURGE_ENABLED = origEnabled;
    }
  });

  test("cron trigger with the right secret runs the sweep only when MAIL_LOG_PURGE_ENABLED=1", async () => {
    const origSecret = process.env.CRON_SECRET;
    const origEnabled = process.env.MAIL_LOG_PURGE_ENABLED;
    process.env.CRON_SECRET = "cron-secret-for-test";
    process.env.MAIL_LOG_PURGE_ENABLED = "1";
    try {
      await cleanupProbe();
      await insertProbe(50);
      const res = await handleCron(
        new Request("http://127.0.0.1:3999/api/cron/purge-mail-log", {
          headers: { Authorization: "Bearer cron-secret-for-test" },
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; deleted: number };
      expect(body.ok).toBe(true);
      expect(body.deleted).toBeGreaterThanOrEqual(1);
      expect(await countProbe()).toBe(0);
    } finally {
      await cleanupProbe();
      if (origSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = origSecret;
      if (origEnabled === undefined) delete process.env.MAIL_LOG_PURGE_ENABLED;
      else process.env.MAIL_LOG_PURGE_ENABLED = origEnabled;
    }
  });
});
