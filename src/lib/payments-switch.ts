/**
 * Server-side payments KILL SWITCH.
 *
 * Payments are OFF unless `PAWLS_PAYMENTS_ENABLED` is exactly `"1"`. Absent,
 * empty, `"0"`, `"true"`, `"yes"` or any other value means DISABLED — the
 * switch fails closed, so a missing or mistyped variable can never switch money
 * on by accident.
 *
 * When disabled, the two live money entry points refuse with
 * HTTP 503 « Paiements bientôt disponibles » before any Stripe call, any
 * signature verification and any database access:
 *   - `createMembershipCheckout`  (src/db/payments.ts)
 *   - the Stripe webhook          (src/routes/api/webhooks/stripe.ts →
 *                                  src/db/webhook-core.ts, shared with the Bun
 *                                  runtime's webhook-handler.ts)
 *
 * Read at CALL time (never cached at module load), so flipping the variable
 * takes effect on the next request without a rebuild.
 */

export const PAYMENTS_DISABLED_STATUS = 503;
export const PAYMENTS_DISABLED_CODE = "PAYMENTS_DISABLED";
export const PAYMENTS_DISABLED_MESSAGE = "Paiements bientôt disponibles";

/** True only for the exact string "1". Everything else is disabled. */
export function paymentsEnabled(): boolean {
  return process.env.PAWLS_PAYMENTS_ENABLED === "1";
}
