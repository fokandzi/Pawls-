/**
 * Payments KILL SWITCH — hermetic proof (no network, no Stripe, no database).
 *
 * Owner directive 2026-12-11 (item A): payments are off unless
 * PAWLS_PAYMENTS_ENABLED === "1"; absent or any other value means disabled.
 * While disabled, BOTH live money entry points must refuse with HTTP 503
 * « Paiements bientôt disponibles » BEFORE any Stripe call:
 *   1. createMembershipCheckout  (src/db/payments.ts — real handler, called directly)
 *   2. the Stripe webhook        (src/db/webhook-core.ts — the handler behind
 *                                 /api/webhooks/stripe and the Bun webhook-handler.ts)
 *
 * Why the refusals prove "no Stripe call": this suite runs inside the hermetic
 * runner, where every outbound socket (net/tls/http/https/undici, which carries
 * the Stripe SDK) and fetch throw `HERMETIC: ...`. A test below proves that
 * guard is armed. So a refusal path that returns a clean 503 cannot have
 * reached Stripe — reaching it would raise the HERMETIC error instead.
 */
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createMembershipCheckoutHandler, deriveCheckout } from "./payments";
import { handleStripeWebhookRequest } from "./webhook-core";
import {
  PAYMENTS_DISABLED_CODE,
  PAYMENTS_DISABLED_MESSAGE,
  PAYMENTS_DISABLED_STATUS,
  paymentsEnabled,
} from "../lib/payments-switch";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const MEMBERSHIP_INPUT = { breederId: 1, tier: "plus" as const, priceCents: 799 };
const ANON_REQUEST = () => new Request("http://localhost:3000");
const WEBHOOK_REQUEST = () =>
  new Request("http://localhost/api/webhooks/stripe", {
    method: "POST",
    headers: { "stripe-signature": "t=1,v1=deadbeef" },
    body: JSON.stringify({ id: "evt_kill_switch", type: "checkout.session.completed" }),
  });

/** Files under src/ (excluding tests) that reference the switch at all. */
function switchReferences(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        const text = readFileSync(p, "utf8");
        if (/PAWLS_PAYMENTS_ENABLED|paymentsEnabled\s*\(/.test(text)) out.push(p.slice(SRC.length));
      }
    }
  };
  walk(SRC);
  return out.sort();
}

describe("payments kill switch (PAWLS_PAYMENTS_ENABLED)", () => {
  let saved: string | undefined;

  beforeEach(() => {
    saved = process.env.PAWLS_PAYMENTS_ENABLED;
    delete process.env.PAWLS_PAYMENTS_ENABLED;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.PAWLS_PAYMENTS_ENABLED;
    else process.env.PAWLS_PAYMENTS_ENABLED = saved;
  });

  test("switch absent = disabled, and the message is exactly the French one", () => {
    expect(paymentsEnabled()).toBe(false);
    expect(PAYMENTS_DISABLED_STATUS).toBe(503);
    expect(PAYMENTS_DISABLED_CODE).toBe("PAYMENTS_DISABLED");
    expect(PAYMENTS_DISABLED_MESSAGE).toBe("Paiements bientôt disponibles");
  });

  test("createMembershipCheckout refuses 503 with no Stripe call, even with a Stripe key present", async () => {
    // A key is configured: without the switch this would build a Stripe client
    // and create a session. The refusal must still come first.
    process.env.STRIPE_SECRET_KEY = "sk_test_kill_switch_never_used";
    try {
      const res = await createMembershipCheckoutHandler({
        data: MEMBERSHIP_INPUT,
        request: ANON_REQUEST(),
      });
      expect((res as { url?: string }).url).toBe(undefined);
      expect((res as { status?: number }).status).toBe(503);
      expect((res as { code?: string }).code).toBe(PAYMENTS_DISABLED_CODE);
      expect((res as { error?: string }).error).toBe(PAYMENTS_DISABLED_MESSAGE);
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
    }
  });

  test("the Stripe webhook refuses 503 before signature verification, even with secrets present", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_kill_switch_never_used";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_kill_switch_never_used";
    try {
      const res = await handleStripeWebhookRequest(WEBHOOK_REQUEST());
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error?: string; code?: string; received?: boolean };
      expect(body.code).toBe(PAYMENTS_DISABLED_CODE);
      expect(body.error).toBe(PAYMENTS_DISABLED_MESSAGE);
      // Never acknowledged as processed, and never reached the 400 a bad
      // signature would produce.
      expect(body.received).toBe(undefined);
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
      delete process.env.STRIPE_WEBHOOK_SECRET;
    }
  });

  test("only the exact value '1' enables payments — every other value stays disabled", async () => {
    for (const value of ["", "0", "true", "TRUE", "yes", "on", " 1", "1 ", "01"]) {
      process.env.PAWLS_PAYMENTS_ENABLED = value;
      expect(paymentsEnabled()).toBe(false);
      const membership = await createMembershipCheckoutHandler({
        data: MEMBERSHIP_INPUT,
        request: ANON_REQUEST(),
      });
      expect((membership as { status?: number }).status).toBe(503);
      const hook = await handleStripeWebhookRequest(WEBHOOK_REQUEST());
      expect(hook.status).toBe(503);
    }
  });

  test("with the switch ON both entry points are no longer blocked by it", async () => {
    process.env.PAWLS_PAYMENTS_ENABLED = "1";
    // Webhook: the switch is passed, the request reaches the secret gate
    // (injected empty secret, dev mode) — proof the 503 above was the switch.
    const hook = await handleStripeWebhookRequest(
      new Request("http://localhost/api/webhooks/stripe", { method: "POST" }),
      { isProd: false, secret: "" },
    );
    expect(hook.status).toBe(200);
    // Membership: reaches authentication and stops there for an anonymous
    // caller — no 503, no Stripe call.
    const membership = await createMembershipCheckoutHandler({
      data: MEMBERSHIP_INPUT,
      request: ANON_REQUEST(),
    });
    expect((membership as { status?: number }).status).toBe(undefined);
    expect((membership as { error?: string }).error).toBe("Please log in to continue.");
  });

  test("no other entry point is affected: the booking checkout keeps its own checks", async () => {
    // deriveCheckout (the /book booking checkout) is NOT gated by this switch.
    // Anonymous caller, payments disabled: it still answers with its own auth
    // refusal, never the payments 503.
    const res = (await deriveCheckout(ANON_REQUEST(), 1, {
      stripeCreate: async () => ({ id: "cs_never_created", url: "https://never.example" }),
    })) as { status?: number; code?: string; error?: string };
    expect(res.status).toBe(401);
    expect(res.code).toBe("UNAUTHENTICATED");
    expect(res.error).not.toBe(PAYMENTS_DISABLED_MESSAGE);
  });

  test("only the two money entry points reference the switch", () => {
    expect(switchReferences()).toEqual([
      "db/payments.ts",
      "db/webhook-core.ts",
      "lib/payments-switch.ts",
    ]);
  });

  test("the no-network guard this proof relies on is armed", async () => {
    let message = "";
    try {
      await fetch("https://api.stripe.com/v1/checkout/sessions");
    } catch (err) {
      message = String((err as Error).message);
    }
    expect(message).toContain("HERMETIC");
  });
});
