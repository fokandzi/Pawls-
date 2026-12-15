# Launch-line E2E rerun — local prod-shaped server (:3999) vs Vercel preview

**Run date:** 2026-12-14. **Launch line:** `65b8bb9`. **Branch:** `e2e/1214-local-prod-shaped`.

**Status: flows 2, 4, 7–12, 14, 15, 16 ran to completion over real HTTP. Flow 13 (screenshots) was NOT
taken. Flows 9 and 15/16 have real failures; flow 2 has one harness-assertion failure and one honest
"not proven".** Full log: `launch/e2e-1212/logs/run-e2e-1214-local.log` (copied from `/tmp/ba/run.log`),
server stdout: `launch/e2e-1212/logs/server-1214.log`.

## Environment — what was actually run

| | This run (local) | Previous run (Vercel preview) |
|---|---|---|
| Host | prod-shaped Bun server mirroring `serve.ts` on `127.0.0.1:3999` | `pawls-2pselcdeq-…vercel.app`, target preview |
| Source | `65b8bb9`, freshly built with `vite build` (`dist/` from this commit) | `07c7096` |
| Database | isolated Neon branch `ep-crimson-butterfly-zaheftun` (guard in the harness refuses any other host) | same branch |
| Mail | `PAWLS_DEV_MAIL_LINKS=1`, `NODE_ENV` unset, no `VERCEL_ENV`, `RESEND_API_KEY` unset → TEST MODE | same, but **no dev links** (Vercel sets `VERCEL_ENV`, so `devRawLinksAllowed()` can never fire) |
| Tokens | read from the server's stdout log — the only path to a real token | unreadable: `mail_log.body` is redacted by design |
| Uploadthing | token unset → honest 503 | stale token → 401/503 |
| Result | **72/81 checks passed**; flows with a failure: 2, 9, 10, 15, 16 | stopped at flow 7, 0 screenshots |

Harness changes on this branch (`launch/e2e-1212/run-e2e.ts`):
- `devLinkToken(email, kind)` reads `/verify-email?token=` / `/reset-password?token=` from the server
  stdout (`PAWLS_SERVER_LOG`), last match per recipient. Nothing writes `email_verified_at` by SQL —
  the app sets it when the token is consumed over HTTP.
- Flow 2 verifies **A and B** through their own real tokens; B's verification is the prerequisite
  that lets B's dog appear in A's feed (discovery filters candidates on `email_verified_at`).
- Flow 4 takes the reset token from the same dev link instead of the redacted `mail_log.body`.
- Every request sends `X-Forwarded-For: 203.0.113.91` so rate-limit buckets belong to this run.

## Proven locally (real HTTP, real DB rows)

- **2 — Verification:** mail_log row written, FR subject, body stored redacted; raw link present in
  server stdout; token consumed → `email_verified=true` for A **and** B (302 → `/match/create?verified=1`).
  Delivery to a real inbox: **NOT PROVEN** (no `RESEND_API_KEY`; the app says "aucun email envoyé").
- **4 — Password reset:** request accepted, reset mail composed (FR), token from the dev link applied
  (302 → `/login?reset=1`), new password logs in, old password 401, token single-use (404).
- **7 — Discovery + match:** A's feed `count=17 seesB=true`; mutual likes create `matches #52`; both
  sides see the match.
- **8 — Messaging:** conversation from the real match, A→B message, B unread 1, B marks read
  (`readCount=1`), B→A reply, thread shows both messages in order.
- **10 — Authorization:** A cannot edit/delete B's dog (404), cannot read/post/mark-read B's
  conversation (404), anonymous cannot list conversations or post (401), forged sender id ignored
  (server identity wins). One check failed only because no booking existed (see below).
- **11 — Account deletion:** mismatched email refused (400); account and dependants gone
  (users 0, tokens 0, sessions 0, 302 → `/?deleted=1`); dead session `/auth/me` → null.
- **12 — Admin/moderation:** non-admin 403 on the API and 404 on the page; admin queue, audit log
  (200 rows) and moderation page render in French.
- **14 — French consistency:** 9 pages all `lang="fr"`, no `[object Promise]`, no untranslated keys,
  no English UI strings from the probe list.
- **15 (partial):** `/api/stripe-webhook` fail-closed 501; no checkout in the UI.
- **16 (partial):** no PostHog script or init in served HTML; no analytics consent endpoint (404).
- Also green: registration ×5, duplicate-email honesty, **minor refusal at 18 (400, French copy)**,
  dog create/edit/validation, photo upload honest 503 with `photo_url` NULL, login/lockout at 6.

## Failed or not proven in this run (real findings, not harness noise)

- **9 — Booking: 3 failures.** Provider application created and approved, availability window written,
  but `GET /api/bookings/availability?providerId=100` answers **403 `PROVIDER_NOT_BOOKABLE`** with an
  **English** body (`"This provider is not available for bookings."`). No slot, no booking row, so the
  customer's list is empty. Needs diagnosis: an approved provider is still not bookable.
- **10 — "B cannot read A's booking by id" FAIL:** returned 404 `NOT_FOUND` where the harness expected
  403. Because flow 9 created no booking, there is nothing to read — the 404 is defensible, the
  expectation is wrong in this sequence.
- **15 — `createMembershipCheckout` FAIL:** `HTTP 500 {"status":500,"unhandled":true,"message":"HTTPError"}`
  on the direct `/_serverFn/<id>` call (the id is a build-time hash; likely not resolvable on the local
  server). **Stripe webhook FAIL:** `/api/webhooks/stripe` answered **503 `PAYMENTS_DISABLED`**
  (fail-closed, but not the expected 4xx signature refusal).
- **16 — client bundle FAIL:** `/assets/index-CIG209Nk.js` contains a `posthog`/`app.posthog.com`
  match. Not shown to initialise a tracker, but the string is shipped.
- **2 — harness assertion FAIL:** my own check required a `token=` inside `mail_log.body`, which is
  redacted by design; the pass criterion should be "body redacted + FR subject". The token itself was
  proven via the stdout link (next line, PASS).
- **13 — Screenshots: NOT TAKEN.** No 1440×900 or 390×844 captures exist for this run.

## English strings — only what reached the screen

Nothing in this run was seen rendered on a screen (no browser was driven; flow 13 did not run). The
one English string observed over HTTP is an **API body**, and whether the client shows it is stated
where it is known from code, never asserted as seen.

| String (verbatim) | Where it was observed | Reached the screen? |
|---|---|---|
| `"This provider is not available for bookings."` (`PROVIDER_NOT_BOOKABLE`) | `GET /api/bookings/availability` 403, this run | **unproven** — `book.$providerId.tsx` prefers `messageFr`, falls back to `message`, so this English text is what would render when no French field is present |
| `"This webhook endpoint is retired. Deliver Stripe events to /api/webhooks/stripe."` | `POST /api/stripe-webhook` 501, this run | no — JSON only, no page renders it |
| `{"status":500,"unhandled":true,"message":"HTTPError"}` | `/_serverFn/…` 500, this run | unproven — no page calls it in this flow |

No other English string reached anything observable in this run. The rest of the previously listed
English API bodies were not exercised on screen and are not claimed here.

## Hard limits respected

No production deploy, no `--prod`, no production env change, no Neon branch created or deleted, no
spend. `email_verified_at` was never written by SQL — the real token endpoints set it. Connection
strings, cookies and tokens were never printed by the harness.
