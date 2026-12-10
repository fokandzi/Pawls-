/**
 * Hermetic tests for the sandbox-only mailer recipient allowlist
 * (PAWLS_MAIL_RECIPIENT_ALLOWLIST).
 *
 *   bun test src/lib/auth/mailer-allowlist.test.ts
 *
 * Nothing here touches a database or the network: the mailer's injectable
 * mail_log sink records the rows it would write and global fetch is replaced, so
 * a "sent" assertion can only be satisfied by our own stub being called — never
 * by a real Resend request. No module mocking is used, so this suite behaves
 * identically under `bun test` and under scripts/hermetic-test/run.mjs (Node).
 *
 * Covered: allowed recipient is sent; non-allowlisted recipient is refused with
 * no provider call, no mail_log row and no address in the log; unset env var
 * keeps today's behaviour.
 */
import { describe, expect, test, beforeEach, afterEach } from "bun:test";

type Mailer = typeof import("./mailer");
type MailLogEntry = import("./mailer").MailLogEntry;

// Hermetic mail_log: the mailer's own injectable sink records every row it would
// write, so nothing here connects to a database and no module mocking is needed
// (the same code runs identically under Bun and under the Node hermetic runner).
const rows: MailLogEntry[] = [];

const ALLOWED = "qa-allowed@pawls.club";
const BLOCKED = "real-customer@example.com";

let mailer: Mailer;
let fetchCalls: { url: string; body: any }[];
let realFetch: typeof globalThis.fetch;
let warnLines: string[];
let realWarn: typeof console.warn;
const savedEnv = { key: process.env.RESEND_API_KEY, list: process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST };

const message = (to: string) => ({
  to,
  subject: "Verify your Pawls account",
  text: "hello",
  html: "<p>hello</p>",
});

// Hooks live INSIDE the describe on purpose: the hermetic runner keeps one
// global hook root for the whole run, so a file-level beforeEach that swaps
// fetch / RESEND_API_KEY would leak into the other suites in the same run.
describe("mailer recipient allowlist", () => {
  beforeEach(async () => {
    mailer = await import("./mailer");
    rows.length = 0;
    mailer.setMailLogSink((entry) => {
      rows.push(entry);
    });
    fetchCalls = [];
    realFetch = globalThis.fetch;
    realWarn = console.warn;
    warnLines = [];
    console.warn = (...args: unknown[]) => {
      warnLines.push(args.map(String).join(" "));
    };
    globalThis.fetch = (async (url: any, init: any) => {
      fetchCalls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(JSON.stringify({ id: "stub-id-123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof globalThis.fetch;
    // Prod mode, so "was it really sent?" is observable through fetch.
    process.env.RESEND_API_KEY = "re_stub_key_for_tests";
    delete process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST;
  });

  afterEach(() => {
    mailer.setMailLogSink(null);
    globalThis.fetch = realFetch;
    console.warn = realWarn;
    if (savedEnv.key === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = savedEnv.key;
    if (savedEnv.list === undefined) delete process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST;
    else process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST = savedEnv.list;
  });

  test("allowlisted recipient is sent normally", async () => {
    process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST = ` someone-else@example.org , ${ALLOWED.toUpperCase()} `;

    const res = await mailer.sendMail(message(ALLOWED));

    expect(res).toEqual({ ok: true, mode: "prod", id: "stub-id-123" });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].body.to).toEqual([ALLOWED]);
    // The attempt is recorded honestly, as before: exactly one mail_log row,
    // carrying the address and the provider id Resend returned.
    expect(rows).toHaveLength(1);
    expect(rows[0].to).toBe(ALLOWED);
    expect(rows[0].mode).toBe("prod");
    expect(rows[0].status).toBe("sent");
    expect(rows[0].providerId).toBe("stub-id-123");
    expect(rows[0].error ?? null).toBeNull();
    expect(warnLines).toHaveLength(0);
  });

  test("non-allowlisted recipient is refused: no send, no mail_log row, no address in the log", async () => {
    process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST = ALLOWED;

    const res = await mailer.sendMail(message(BLOCKED));

    // Refused, and honestly reported as not sent.
    expect(res.ok).toBe(false);
    expect((res as any).mode).toBe("blocked");
    // No provider call at all.
    expect(fetchCalls).toHaveLength(0);
    // No mail_log row at all (that table stores the address).
    expect(rows).toHaveLength(0);
    // Something was logged, and it contains neither the address nor its domain.
    expect(warnLines).toHaveLength(1);
    expect(warnLines[0]).toContain("REFUSED");
    expect(warnLines[0]).not.toContain(BLOCKED);
    expect(warnLines[0]).not.toContain("example.com");
    expect(warnLines[0]).not.toContain("real-customer");
  });

  test("unset allowlist keeps today's behaviour (any recipient is sent)", async () => {
    delete process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST;

    const res = await mailer.sendMail(message(BLOCKED));

    expect(res).toEqual({ ok: true, mode: "prod", id: "stub-id-123" });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].body.to).toEqual([BLOCKED]);
    expect(mailer.mailRecipientAllowlist()).toBeNull();
    expect(mailer.recipientAllowed(BLOCKED)).toBe(true);
  });

  test("a blank allowlist is treated as unset, not as refuse-everything", async () => {
    process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST = " , ,, ";

    expect(mailer.mailRecipientAllowlist()).toBeNull();
    const res = await mailer.sendMail(message(BLOCKED));
    expect(res.ok).toBe(true);
    expect(fetchCalls).toHaveLength(1);
  });
});
