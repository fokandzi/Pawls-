/**
 * Hermetic tests for the sandbox-only mailer recipient allowlist
 * (PAWLS_MAIL_RECIPIENT_ALLOWLIST).
 *
 *   bun test src/lib/auth/mailer-allowlist.test.ts
 *
 * Nothing here touches a database or the network: `sql` is a recording stub and
 * global fetch is replaced, so a "sent" assertion can only be satisfied by our
 * own stub being called — never by a real Resend request.
 *
 * Covered: allowed recipient is sent; non-allowlisted recipient is refused with
 * no provider call, no mail_log row and no address in the log; unset env var
 * keeps today's behaviour.
 */
import { describe, expect, test, beforeEach, afterEach, mock } from "bun:test";

type Query = { text: string; values: unknown[] };
const queries: Query[] = [];

// Hermetic DB: record every statement, never connect anywhere.
mock.module("../../db", () => ({
  sql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.join("?"), values });
    return Promise.resolve([] as unknown[]);
  },
}));

type Mailer = typeof import("./mailer");

const ALLOWED = "qa-allowed@pawls.club";
const BLOCKED = "real-customer@example.com";

let mailer: Mailer;
let fetchCalls: { url: string; body: any }[];
let realFetch: typeof globalThis.fetch;
let warnLines: string[];
let realWarn: typeof console.warn;
const savedEnv = { key: process.env.RESEND_API_KEY, list: process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST };

beforeEach(async () => {
  mailer = await import("./mailer");
  queries.length = 0;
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
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  if (savedEnv.key === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = savedEnv.key;
  if (savedEnv.list === undefined) delete process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST;
  else process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST = savedEnv.list;
});

const message = (to: string) => ({
  to,
  subject: "Verify your Pawls account",
  text: "hello",
  html: "<p>hello</p>",
});

describe("mailer recipient allowlist", () => {
  test("allowlisted recipient is sent normally", async () => {
    process.env.PAWLS_MAIL_RECIPIENT_ALLOWLIST = ` someone-else@example.org , ${ALLOWED.toUpperCase()} `;

    const res = await mailer.sendMail(message(ALLOWED));

    expect(res).toEqual({ ok: true, mode: "prod", id: "stub-id-123" });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].body.to).toEqual([ALLOWED]);
    // The attempt is recorded honestly, as before.
    expect(queries.some((q) => q.text.includes("INSERT INTO mail_log") && q.values.includes(ALLOWED))).toBe(true);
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
    // No mail_log row (that table stores the address).
    expect(queries.filter((q) => q.text.includes("mail_log"))).toHaveLength(0);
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
