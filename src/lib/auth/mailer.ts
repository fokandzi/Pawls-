/**
 * Transactional mailer — Resend adapter with an honest TEST/DEV mode.
 *
 * Mode determination:
 *   - PROD mode:  RESEND_API_KEY is set → the message is really sent through
 *                 the Resend REST API (POST https://api.resend.com/emails).
 *   - TEST mode:  no key configured (dev, CI, and any environment where the
 *                 owner has not added the secret yet). Emails are NEVER sent —
 *                 the content is logged to the server console and appended to
 *                 mail_log with mode='test'. Callers MUST surface this to the
 *                 user ("no email was sent: delivery is not configured here")
 *                 instead of claiming a message went out.
 *
 * Every outbound attempt is recorded in mail_log with an honest status:
 *   - test mode  → mode='test',  status='test'   (never claims delivery)
 *   - prod ok    → mode='prod',  status='sent', provider_id=<Resend id>
 *   - prod fail  → mode='prod',  status='failed', error=<provider detail>
 *
 * sendMail returns { ok, mode, error? } — it never reports ok:true for prod
 * unless Resend accepted the message. Flows that REQUIRE email treat ok=false
 * (prod failure) as a controlled 503.
 */
import { sql } from "../../db";
import { redactTokenLinks } from "./email-tokens";

const RESEND_URL = "https://api.resend.com/emails";
const DEFAULT_FROM = "Pawls <no-reply@pawls.club>";

export type MailResult =
  | { ok: true; mode: "test" }
  | { ok: true; mode: "prod"; id?: string }
  | { ok: false; mode: "prod"; error: string }
  /** Sandbox allowlist refused this recipient: nothing was sent, nothing stored. */
  | { ok: false; mode: "blocked"; error: string };

/**
 * Sandbox-only recipient allowlist (2026-12-07).
 *
 * PAWLS_MAIL_RECIPIENT_ALLOWLIST holds a comma-separated list of addresses that
 * may receive mail from this environment (e.g. "qa@pawls.club,owner@example.com").
 *
 *   - unset / empty  → today's behaviour, no restriction.
 *   - set            → a send to any address NOT on the list is REFUSED before
 *                      anything leaves the process: no provider call, no
 *                      mail_log row (that table stores the address), and the
 *                      console line never contains the recipient.
 *
 * Matching is exact on the whole address, trimmed and case-insensitive. A
 * domain wildcard is deliberately not supported: an allowlist that can be
 * widened by a typo is not an allowlist.
 */
export function mailRecipientAllowlist(): string[] | null {
  const raw = process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST;
  if (raw === undefined) return null;
  const list = raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  // An explicitly set but empty/blank value means "no list" — treat it as unset
  // rather than as a list that refuses every recipient.
  return list.length > 0 ? list : null;
}

/** True when this recipient may be mailed from here (always true when no list is set). */
export function recipientAllowed(to: string): boolean {
  const list = mailRecipientAllowlist();
  if (!list) return true;
  return list.includes(String(to ?? "").trim().toLowerCase());
}

export function mailMode(): "test" | "prod" {
  return process.env.RESEND_API_KEY ? "prod" : "test";
}

/** Sender address — RESEND_FROM wins, MAIL_FROM kept as a legacy alias. */
export function mailFrom(): string {
  return process.env.RESEND_FROM || process.env.MAIL_FROM || DEFAULT_FROM;
}

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface MailLogEntry {
  to: string;
  subject: string;
  body: string;
  mode: "test" | "prod";
  status: "test" | "sent" | "failed";
  error?: string | null;
  providerId?: string | null;
}

/** Where delivery attempts are appended. The real one is the `mail_log` table. */
export type MailLogSink = (entry: MailLogEntry) => Promise<void> | void;

let mailLogSink: MailLogSink | null = null;

/**
 * Test/drill seam (2026-12-10): replace the mail_log writer so a suite can
 * observe exactly what would be stored without a database, a module mock or any
 * module mocking at all. Pass `null` to restore the real SQL insert.
 *
 * While a sink is installed the opportunistic retention sweep is skipped too —
 * a replaced sink means "nothing here may touch the real table".
 */
export function setMailLogSink(sink: MailLogSink | null): void {
  mailLogSink = sink;
}

/**
 * Append one delivery attempt to mail_log. Never throws: a logging failure must
 * not break a flow that has already performed its side effect. The status /
 * error / provider_id columns are added by migration 007 and mirrored by
 * ensureAuthTables(); if they are not present yet (fresh DB), fall back to the
 * original column set so the attempt is still recorded honestly.
 */
async function recordMail(entry: MailLogEntry): Promise<void> {
  if (mailLogSink) {
    try {
      await mailLogSink(entry);
    } catch (err) {
      console.error("[auth-mail] mail_log sink failed (continuing)", err);
    }
    return;
  }
  try {
    await sql()`
      INSERT INTO mail_log ("to", subject, body, mode, status, error, provider_id)
      VALUES (${entry.to}, ${entry.subject}, ${entry.body}, ${entry.mode}, ${entry.status},
              ${entry.error ?? null}, ${entry.providerId ?? null})
    `;
  } catch (err) {
    console.error("[auth-mail] mail_log insert with delivery status failed — retrying legacy shape", err);
    try {
      await sql()`
        INSERT INTO mail_log ("to", subject, body, mode)
        VALUES (${entry.to}, ${entry.subject}, ${entry.body}, ${entry.mode})
      `;
    } catch (err2) {
      console.error("[auth-mail] failed to append mail to mail_log (continuing)", err2);
    }
  }
}

/**
 * Raw verify/reset links may be printed to the console only on a developer's
 * own machine (opt-in, never on Vercel, never with NODE_ENV=production). Every
 * other log line and every mail_log row carries the redacted body: a stored or
 * logged link is a working login/reset credential.
 */
function devRawLinksAllowed(): boolean {
  return (
    process.env.PAWLS_DEV_MAIL_LINKS === "1" &&
    process.env.NODE_ENV !== "production" &&
    !process.env.VERCEL_ENV
  );
}

/**
 * mail_log retention policy (2026-11-27).
 *
 * mail_log exists to answer "did we try to send this, and did it work?" for
 * support and incident work. It is NOT an archive: bodies, addresses and
 * provider ids have no business sitting there forever. Rows older than
 * MAIL_LOG_RETENTION_DAYS are deleted — opportunistically once an hour from a
 * sending process (see maybePurgeMailLog) and on demand via
 * scripts/security/purge-mail-log.ts, which is what a scheduled job should run.
 */
export const MAIL_LOG_RETENTION_DAYS = 30;

/** Delete mail_log rows older than `retentionDays`. Idempotent; returns the count. */
export async function purgeMailLog(retentionDays = MAIL_LOG_RETENTION_DAYS): Promise<number> {
  const days = Math.max(1, Math.floor(retentionDays));
  try {
    const rows = (await sql()`
      DELETE FROM mail_log
      WHERE created_at < NOW() - make_interval(days => ${days})
      RETURNING id
    `) as unknown as unknown[];
    return rows.length;
  } catch (err) {
    // A retention sweep must never fail a send.
    console.error("[auth-mail] mail_log retention sweep failed (continuing)", err);
    return 0;
  }
}

let lastMailLogSweep = 0;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** Fire-and-forget retention sweep, at most once per process per hour. */
function maybePurgeMailLog(): void {
  // A replaced sink means the real table is off-limits (tests, drills).
  if (mailLogSink) return;
  const now = Date.now();
  if (now - lastMailLogSweep < SWEEP_INTERVAL_MS) return;
  lastMailLogSweep = now;
  void purgeMailLog();
}

export async function sendMail(message: MailMessage): Promise<MailResult> {
  maybePurgeMailLog();

  // Sandbox allowlist gate: refused BEFORE any provider call and BEFORE any
  // mail_log row, because mail_log stores the address. The log line below
  // deliberately carries the subject only — never the recipient, never the
  // body (a body can carry a reset link or the address itself).
  if (!recipientAllowed(message.to)) {
    console.warn(
      `[auth-mail][RECIPIENT NOT ALLOWLISTED — REFUSED] subject="${message.subject}" — send blocked by PAWLS_MAIL_RECIPIENT_ALLOWLIST`,
    );
    return { ok: false, mode: "blocked", error: "Recipient not on the sandbox allowlist" };
  }

  const mode = mailMode();
  if (mode === "test") {
    const raw = `TO: ${message.to}\nSUBJECT: ${message.subject}\nTEXT:\n${message.text}\nHTML:\n${message.html}`;
    const body = redactTokenLinks(raw);
    // Console log must make the test nature unmistakable.
    console.log(
      `[auth-mail][TEST MODE — NOT SENT] to=${message.to} subject="${message.subject}"\n${devRawLinksAllowed() ? raw : body}`,
    );
    await recordMail({
      to: message.to,
      subject: message.subject,
      body,
      mode: "test",
      status: "test",
      error: null,
    });
    return { ok: true, mode: "test" };
  }

  // PROD mode: actually send via Resend.
  const apiKey = process.env.RESEND_API_KEY;
  const from = mailFrom();
  const body = redactTokenLinks(
    `TO: ${message.to}\nFROM: ${from}\nSUBJECT: ${message.subject}\nTEXT:\n${message.text}\nHTML:\n${message.html}`,
  );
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
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      console.error(`[auth-mail][PROD] Resend error ${res.status}: ${detail}`);
      const error = `Email provider error (${res.status})`;
      await recordMail({
        to: message.to,
        subject: message.subject,
        body,
        mode: "prod",
        status: "failed",
        error: `${error}${detail ? `: ${detail}` : ""}`,
      });
      return { ok: false, mode: "prod", error };
    }
    const json = (await res.json().catch(() => ({}))) as { id?: string };
    console.log(`[auth-mail][PROD] sent to=${message.to} subject="${message.subject}" id=${json.id ?? "n/a"}`);
    await recordMail({
      to: message.to,
      subject: message.subject,
      body,
      mode: "prod",
      status: "sent",
      providerId: json.id ?? null,
    });
    return { ok: true, mode: "prod", id: json.id };
  } catch (err: any) {
    console.error("[auth-mail][PROD] send failed", err);
    const error = "Email provider unavailable";
    await recordMail({
      to: message.to,
      subject: message.subject,
      body,
      mode: "prod",
      status: "failed",
      error: `${error}: ${String(err?.message ?? err).slice(0, 200)}`,
    });
    return { ok: false, mode: "prod", error };
  }
}

/** True when this environment would actually deliver email (used for copy). */
export function emailDeliveryMode(): "test" | "prod" {
  return mailMode();
}

/** True when outbound email can really be delivered from this environment. */
export function emailConfigured(): boolean {
  return mailMode() === "prod";
}

// --- templates -----------------------------------------------------------------

export function baseUrl(): string {
  return process.env.PUBLIC_SITE_URL || "https://pawls.club";
}

// Pawls launches French-first (Paris / Ile-de-France) and the recipient's
// language is not known reliably at send time, so the transactional emails are
// bilingual: French first, English below. Same link, same expiry wording.
export function verificationEmail(to: string, token: string): MailMessage {
  const link = `${baseUrl()}/verify-email?token=${encodeURIComponent(token)}`;
  return {
    to,
    subject: "Confirmez votre compte Pawls / Verify your Pawls account",
    text: `Bienvenue sur Pawls ! Confirmez votre adresse email pour activer votre compte :\n\n${link}\n\nCe lien expire dans 24 heures. Si vous n'avez pas créé de compte Pawls, ignorez cet email.\n\n---\n\nWelcome to Pawls! Confirm your email address to activate your account:\n\n${link}\n\nThis link expires in 24 hours. If you didn't create a Pawls account, you can ignore this email.`,
    html: `<p>Bienvenue sur Pawls ! Confirmez votre adresse email pour activer votre compte :</p><p><a href="${link}">Confirmer mon email</a></p><p>Ce lien expire dans 24 heures. Si vous n'avez pas créé de compte Pawls, ignorez cet email.</p><hr><p>Welcome to Pawls! Confirm your email address to activate your account:</p><p><a href="${link}">Verify my email</a></p><p>This link expires in 24 hours. If you didn't create a Pawls account, you can ignore this email.</p>`,
  };
}

export function passwordResetEmail(to: string, token: string): MailMessage {
  const link = `${baseUrl()}/reset-password?token=${encodeURIComponent(token)}`;
  return {
    to,
    subject: "Réinitialisez votre mot de passe Pawls / Reset your Pawls password",
    text: `Nous avons reçu une demande de réinitialisation de votre mot de passe Pawls :\n\n${link}\n\nCe lien expire dans 1 heure. Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.\n\n---\n\nWe received a request to reset your Pawls password:\n\n${link}\n\nThis link expires in 1 hour. If you didn't request this, you can safely ignore this email.`,
    html: `<p>Nous avons reçu une demande de réinitialisation de votre mot de passe Pawls :</p><p><a href="${link}">Réinitialiser mon mot de passe</a></p><p>Ce lien expire dans 1 heure. Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.</p><hr><p>We received a request to reset your Pawls password:</p><p><a href="${link}">Reset my password</a></p><p>This link expires in 1 hour. If you didn't request this, you can safely ignore this email.</p>`,
  };
}
