/**
 * Transactional mailer — Resend adapter, fail-closed, redacted.
 *
 * SEC-2026-001: the old "TEST mode" wrote the full message body (verification /
 * reset links carrying live tokens, plus the recipient address) to the server
 * console AND to mail_log.body. That is gone:
 *
 *   - No body, no link and no token is ever written to the console or to
 *     mail_log. Only the subject (a static template string) and the delivery
 *     outcome are logged; mail_log.body stores a fixed redaction marker.
 *   - Sending is active whenever RESEND_API_KEY is configured. There is no
 *     silent fallback to a log-only mode.
 *   - When sending is unavailable (no key, provider error) sendMail returns
 *     ok:false and callers must fail visibly (controlled 503). A message that
 *     was not sent is never reported as sent.
 */
import { sql } from "../../db";

const RESEND_URL = "https://api.resend.com/emails";

/** Stored in mail_log.body — deliberately carries no message content. */
export const MAIL_LOG_REDACTED_BODY = "[redacted — no body, link or token is stored]";

export type MailResult =
  | { ok: true; mode: "prod"; id?: string }
  | { ok: false; mode: "prod" | "unconfigured"; error: string };

/** True when a provider credential exists, i.e. mail can actually be sent. */
export function mailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

export function mailMode(): "prod" | "unconfigured" {
  return mailConfigured() ? "prod" : "unconfigured";
}

/** Kept for callers that show delivery state in copy. */
export function emailDeliveryMode(): "prod" | "unconfigured" {
  return mailMode();
}

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface MailLogRow {
  to: string;
  subject: string;
  body: string;
  mode: string;
}

type MailLogSink = (row: MailLogRow) => Promise<void> | void;

let mailLogSink: MailLogSink | null = null;

/**
 * Replace the mail_log writer (tests, drills). Pass null to restore the table.
 * While a sink is set, the real table and the retention sweep are off-limits.
 */
export function setMailLogSink(sink: MailLogSink | null): void {
  mailLogSink = sink;
}

async function writeMailLog(row: MailLogRow): Promise<void> {
  try {
    if (mailLogSink) {
      await mailLogSink(row);
      return;
    }
    await sql()`
      INSERT INTO mail_log ("to", subject, body, mode)
      VALUES (${row.to}, ${row.subject}, ${row.body}, ${row.mode})
    `;
  } catch (err: any) {
    // Never let the audit row break a send. Error code only — a driver message
    // can echo the row values, and the row is about an email.
    console.error("[auth-mail] mail_log write failed (continuing):", err?.code ?? err?.name ?? "error");
  }
}

export async function sendMail(message: MailMessage): Promise<MailResult> {
  maybePurgeMailLog();

  // Fail closed and visibly: no key means no delivery, no test-mode body dump.
  if (!mailConfigured()) {
    console.error(
      `[auth-mail][NOT CONFIGURED — NOT SENT] subject="${message.subject}" — RESEND_API_KEY is missing`,
    );
    await writeMailLog({
      to: message.to,
      subject: message.subject,
      body: MAIL_LOG_REDACTED_BODY,
      mode: "unconfigured",
    });
    return { ok: false, mode: "unconfigured", error: "Email delivery is not configured" };
  }

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM || "Pawls <no-reply@pawls.club>";
  try {
    const res = await fetch(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
      }),
    });
    if (!res.ok) {
      // Provider error detail may echo addresses/content — keep it out of logs.
      console.error(`[auth-mail][FAILED] subject="${message.subject}" provider status ${res.status}`);
      await writeMailLog({
        to: message.to,
        subject: message.subject,
        body: MAIL_LOG_REDACTED_BODY,
        mode: "failed",
      });
      return { ok: false, mode: "prod", error: `Email provider error (${res.status})` };
    }
    const json = (await res.json().catch(() => ({}))) as { id?: string };
    console.log(`[auth-mail][SENT] subject="${message.subject}" id=${json.id ?? "n/a"}`);
    await writeMailLog({
      to: message.to,
      subject: message.subject,
      body: MAIL_LOG_REDACTED_BODY,
      mode: "prod",
    });
    return { ok: true, mode: "prod", id: json.id };
  } catch (err: any) {
    console.error(
      `[auth-mail][FAILED] subject="${message.subject}" provider unreachable: ${err?.name ?? "error"}`,
    );
    await writeMailLog({
      to: message.to,
      subject: message.subject,
      body: MAIL_LOG_REDACTED_BODY,
      mode: "failed",
    });
    return { ok: false, mode: "prod", error: "Email provider unavailable" };
  }
}

// --- retention -----------------------------------------------------------------

export const MAIL_LOG_RETENTION_DAYS = 30;

/**
 * Delete mail_log rows older than `retentionDays` (default 30). Returns the
 * number of rows removed. Never throws: a retention sweep must not fail a send.
 */
export async function purgeMailLog(retentionDays = MAIL_LOG_RETENTION_DAYS): Promise<number> {
  const days = Math.max(1, Math.floor(Number(retentionDays) || MAIL_LOG_RETENTION_DAYS));
  try {
    const rows = (await sql()`
      DELETE FROM mail_log
      WHERE created_at < NOW() - make_interval(days => ${days}::int)
      RETURNING id
    `) as unknown as unknown[];
    return rows.length;
  } catch (err: any) {
    console.error("[auth-mail] mail_log retention sweep failed (continuing):", err?.code ?? err?.name ?? "error");
    return 0;
  }
}

let lastMailLogSweep = 0;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Opportunistic retention sweep, at most once per process per hour, called on
 * every send. This is the runner the deployment always calls: no external
 * scheduler is needed for the 30-day purge to happen. A cron trigger
 * (/api/cron/purge-mail-log) and scripts/security/purge-mail-log.ts exist too.
 */
function maybePurgeMailLog(): void {
  if (mailLogSink) return; // tests / drills: the real table is off-limits
  const now = Date.now();
  if (now - lastMailLogSweep < SWEEP_INTERVAL_MS) return;
  lastMailLogSweep = now;
  void purgeMailLog();
}

/** Test hook: reset the sweep throttle so the next send sweeps again. */
export function resetMailLogSweepThrottle(): void {
  lastMailLogSweep = 0;
}

// --- templates -----------------------------------------------------------------

export function baseUrl(): string {
  return process.env.PUBLIC_SITE_URL || "https://pawls.club";
}

export function verificationEmail(to: string, token: string): MailMessage {
  const link = `${baseUrl()}/verify-email?token=${encodeURIComponent(token)}`;
  return {
    to,
    subject: "Verify your Pawls account",
    text: `Welcome to Pawls! Confirm your email address to activate your account:\n\n${link}\n\nThis link expires in 24 hours. If you didn't create a Pawls account, you can ignore this email.`,
    html: `<p>Welcome to Pawls! Confirm your email address to activate your account:</p><p><a href="${link}">Verify my email</a></p><p>This link expires in 24 hours. If you didn't create a Pawls account, you can ignore this email.</p>`,
  };
}

export function passwordResetEmail(to: string, token: string): MailMessage {
  const link = `${baseUrl()}/reset-password?token=${encodeURIComponent(token)}`;
  return {
    to,
    subject: "Reset your Pawls password",
    text: `We received a request to reset your Pawls password:\n\n${link}\n\nThis link expires in 1 hour. If you didn't request this, you can safely ignore this email.`,
    html: `<p>We received a request to reset your Pawls password:</p><p><a href="${link}">Reset my password</a></p><p>This link expires in 1 hour. If you didn't request this, you can safely ignore this email.</p>`,
  };
}
