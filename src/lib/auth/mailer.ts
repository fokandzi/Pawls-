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
 *
 * Every outbound attempt is recorded in mail_log with an honest status:
 *   - unconfigured → mode='unconfigured', status='failed' (never sent)
 *   - prod ok      → mode='prod', status='sent', provider_id=<Resend id>
 *   - prod fail    → mode='prod', status='failed', error=<static label only>
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * Conflict resolution — fix/mailer-on-launch-line (2026-12-23)
 *
 * This file merges the PR #41 mailer fix (93cb9e4) into the launch line
 * (fd2b649), which already carried e20bcac's mailer work. Each conflicting
 * hunk and what was chosen:
 *
 *  1. Header / console output — TOOK PR #41. e20bcac's "TEST mode" still wrote
 *     the message body (redacted links only, but the recipient address and
 *     template text included) to the console, and printed raw links on a dev
 *     machine via devRawLinksAllowed(). Both are removed: console lines carry
 *     the static subject and the outcome only, never the recipient, body, link
 *     or token.
 *  2. Fail-closed sending — TOOK PR #41. No RESEND_API_KEY no longer returns
 *     { ok: true, mode: "test" }: it returns { ok: false, mode: "unconfigured" }
 *     and records the attempt as mode='unconfigured', status='failed'. Callers
 *     already 503 on ok:false. mailMode() therefore returns "prod" |
 *     "unconfigured"; the launch line's { ok:true, mode:"test" } branch and its
 *     "test" mode value are gone.
 *  3. Result and mail_log row shape — KEPT THE LAUNCH LINE. MailResult keeps the
 *     sandbox-allowlist "blocked" variant; MailLogEntry keeps status / error /
 *     provider_id (migration 007) and the legacy 4-column fallback in
 *     recordMail(). PR #41's separate MailLogRow / writeMailLog() (4 columns,
 *     mode='failed' for failures) is dropped: a failed prod send is recorded as
 *     mode='prod', status='failed', which is what the launch-line schema and
 *     its allowlist test expect. mail_log.body is always MAIL_LOG_REDACTED_BODY.
 *  4. Sandbox recipient allowlist — KEPT THE LAUNCH LINE
 *     (PAWLS_MAIL_RECIPIENT_ALLOWLIST): a refused recipient is still blocked
 *     before any provider call or mail_log row, with the address never logged.
 *     It runs before the "unconfigured" branch, so the refusal is unchanged.
 *  5. mail_log retention — KEPT BOTH, GATED. purgeMailLog() is the launch line's
 *     implementation with PR #41's explicit ::int cast on the interval day
 *     count. NEW: every purge trigger is gated behind MAIL_LOG_PURGE_ENABLED
 *     ("1" only, default off) — the opportunistic sweep in sendMail, the cron
 *     handler (/api/cron/purge-mail-log, hence the Vercel cron) and the CLI
 *     script. The 264 existing rows are SEC-2026-001 / CNIL evidence and must
 *     not be swept until the founder turns the switch on.
 *  6. emailConfigured() / emailDeliveryMode() — KEPT (launch line callers use
 *     emailConfigured(); it is true only in "prod" mode, i.e. a key is set).
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { sql } from "../../db";

const RESEND_URL = "https://api.resend.com/emails";
const DEFAULT_FROM = "Pawls <no-reply@pawls.club>";

/** Stored in mail_log.body — deliberately carries no message content. */
export const MAIL_LOG_REDACTED_BODY = "[redacted — no body, link or token is stored]";

export type MailResult =
  | { ok: true; mode: "prod"; id?: string }
  | { ok: false; mode: "prod" | "unconfigured"; error: string }
  /** Sandbox allowlist refused this recipient: nothing was sent, nothing stored. */
  | { ok: false; mode: "blocked"; error: string };

/**
 * Sandbox-only recipient allowlist (2026-12-07).
 *
 * PAWLS_MAIL_RECIPIENT_ALLOWLIST holds a comma-separated list of addresses that
 * may receive mail from this environment (e.g. "qa@pawls.club,owner@example.com").
 *
 *   - unset / empty  → no restriction.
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

/** True when a provider credential exists, i.e. mail can actually be sent. */
export function mailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

export function mailMode(): "prod" | "unconfigured" {
  return mailConfigured() ? "prod" : "unconfigured";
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
  mode: "test" | "prod" | "unconfigured";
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
 *
 * Error details are logged by code/name only — a driver message can echo the
 * row values, and the row is about an email.
 */
async function recordMail(entry: MailLogEntry): Promise<void> {
  if (mailLogSink) {
    try {
      await mailLogSink(entry);
    } catch (err: any) {
      console.error("[auth-mail] mail_log sink failed (continuing):", err?.code ?? err?.name ?? "error");
    }
    return;
  }
  try {
    await sql()`
      INSERT INTO mail_log ("to", subject, body, mode, status, error, provider_id)
      VALUES (${entry.to}, ${entry.subject}, ${entry.body}, ${entry.mode}, ${entry.status},
              ${entry.error ?? null}, ${entry.providerId ?? null})
    `;
  } catch (err: any) {
    console.error(
      "[auth-mail] mail_log insert with delivery status failed — retrying legacy shape:",
      err?.code ?? err?.name ?? "error",
    );
    try {
      await sql()`
        INSERT INTO mail_log ("to", subject, body, mode)
        VALUES (${entry.to}, ${entry.subject}, ${entry.body}, ${entry.mode})
      `;
    } catch (err2: any) {
      console.error("[auth-mail] failed to append mail to mail_log (continuing):", err2?.code ?? err2?.name ?? "error");
    }
  }
}

/**
 * mail_log retention policy (2026-11-27).
 *
 * mail_log exists to answer "did we try to send this, and did it work?" for
 * support and incident work. It is NOT an archive. Rows older than
 * MAIL_LOG_RETENTION_DAYS may be deleted — but ONLY when MAIL_LOG_PURGE_ENABLED
 * is explicitly "1" in this environment. Default: off. The 264 rows written
 * before the SEC-2026-001 fix are evidence for the CNIL dossier and must stay
 * until the founder decides otherwise.
 */
export const MAIL_LOG_RETENTION_DAYS = 30;

/** True only when this environment has explicitly opted in to deleting rows. */
export function mailLogPurgeEnabled(): boolean {
  return process.env.MAIL_LOG_PURGE_ENABLED === "1";
}

/**
 * Delete mail_log rows older than `retentionDays`. Idempotent; returns the count.
 * Guarded in depth: this function itself refuses (returns 0, deletes nothing)
 * while MAIL_LOG_PURGE_ENABLED is not "1", so no direct caller — route, cron
 * handler, CLI script or ad-hoc code — can sweep without the explicit opt-in.
 * The triggers keep their own gates too.
 */
export async function purgeMailLog(retentionDays = MAIL_LOG_RETENTION_DAYS): Promise<number> {
  if (!mailLogPurgeEnabled()) return 0;
  const days = Math.max(1, Math.floor(Number(retentionDays) || MAIL_LOG_RETENTION_DAYS));
  try {
    const rows = (await sql()`
      DELETE FROM mail_log
      WHERE created_at < NOW() - make_interval(days => ${days}::int)
      RETURNING id
    `) as unknown as unknown[];
    return rows.length;
  } catch (err: any) {
    // A retention sweep must never fail a send.
    console.error("[auth-mail] mail_log retention sweep failed (continuing):", err?.code ?? err?.name ?? "error");
    return 0;
  }
}

let lastMailLogSweep = 0;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Opportunistic retention sweep, at most once per process per hour, called on
 * every send. Off unless MAIL_LOG_PURGE_ENABLED=1: without it this is a no-op
 * and no row is ever deleted from a sending process.
 */
function maybePurgeMailLog(): void {
  if (!mailLogPurgeEnabled()) return;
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

  // Fail closed and visibly: no key means no delivery, no test-mode body dump.
  if (!mailConfigured()) {
    console.error(
      `[auth-mail][NOT CONFIGURED — NOT SENT] subject="${message.subject}" — RESEND_API_KEY is missing`,
    );
    await recordMail({
      to: message.to,
      subject: message.subject,
      body: MAIL_LOG_REDACTED_BODY,
      mode: "unconfigured",
      status: "failed",
      error: "Email delivery is not configured",
    });
    return { ok: false, mode: "unconfigured", error: "Email delivery is not configured" };
  }

  const apiKey = process.env.RESEND_API_KEY;
  const from = mailFrom();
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
      const error = `Email provider error (${res.status})`;
      await recordMail({
        to: message.to,
        subject: message.subject,
        body: MAIL_LOG_REDACTED_BODY,
        mode: "prod",
        status: "failed",
        error,
      });
      return { ok: false, mode: "prod", error };
    }
    const json = (await res.json().catch(() => ({}))) as { id?: string };
    console.log(`[auth-mail][SENT] subject="${message.subject}" id=${json.id ?? "n/a"}`);
    await recordMail({
      to: message.to,
      subject: message.subject,
      body: MAIL_LOG_REDACTED_BODY,
      mode: "prod",
      status: "sent",
      providerId: json.id ?? null,
    });
    return { ok: true, mode: "prod", id: json.id };
  } catch (err: any) {
    console.error(
      `[auth-mail][FAILED] subject="${message.subject}" provider unreachable: ${err?.name ?? "error"}`,
    );
    const error = "Email provider unavailable";
    await recordMail({
      to: message.to,
      subject: message.subject,
      body: MAIL_LOG_REDACTED_BODY,
      mode: "prod",
      status: "failed",
      error,
    });
    return { ok: false, mode: "prod", error };
  }
}

/** True when this environment would actually deliver email (used for copy). */
export function emailDeliveryMode(): "prod" | "unconfigured" {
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
