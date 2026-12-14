# Preview E2E rerun — flows 7–16 (2026-12-13/14)

**Status: NOT COMPLETE.** Harness fixes landed and a fresh preview was deployed from the launch
line `07c7096`; the rerun got as far as flow 7 and stopped there on two real API contracts the
harness had wrong. Flows 8–16 were not reached, and **no screenshots were taken**.

## Environment actually used
- Preview deployment: `https://pawls-2pselcdeq-fokandzi-2139.vercel.app` (Vercel target **preview**,
  `vercel deploy --prebuilt`, no `--prod`; `pawls.club` untouched). Source: `integration/claude-hardening`
  @ `07c7096`, built with `build-vercel.sh`. Build log `logs/build-1213.log`, deploy `logs/deploy-1213.log`.
- Database: the existing isolated Neon branch `ep-crimson-butterfly-zaheftun`, passed as a
  deployment-scoped `-e DATABASE_URL=…`. No project env changed, no branch created or deleted.
- Build note: `build-vercel.sh` fails if the shell's placeholder `DATABASE_URL` is exported
  (`neon()` rejects it at config load). The build was run with the preview branch URL exported.

## Harness changes (committed on `e2e/1212-harness-fix`, off `07c7096`)
`launch/e2e-1212/run-e2e.ts` (same file as `/home/team/shared/launch/e2e-1212/run-e2e.ts`):
- `createDog()` now takes the owner's **user id** and resolves the row with `WHERE user_id=$1`;
  it aborts loudly (`throw`) instead of continuing when the row is missing.
- Token extraction uses `/token=([A-Za-z0-9_-]+)/` on `mail_log.body` for both verification and reset.
- `rate_limits` is cleared before the duplicate-registration check and before the lockout loop.
- Lockout expectation is now **6** on a fresh bucket; observed `401,401,401,401,401,429` — PASS.
- New check "inscription mineur refusée (18 ans minimum)": dob 2010-06-01 → HTTP 400, no user row,
  French copy ("Âge minimum : 18 ans") — **PASS**.
- Added explicit logins for B, admin and provider after registration.

## Why flow 7 still fails (two real findings, both now in the harness)
1. **Root cause of the 12/12 crash was not the lookup.** Registration does not leave a usable
   session for every account, and a session-less `POST /match/create` redirects to
   `/login?next=/match/create`. With the abort in place this is now visible instead of a `NaN`.
   Fixed by logging B/admin/P in explicitly — dogs #225/#226 were then created (PASS).
2. **Discovery requires a verified email** (`candidateWhere`: `u.email_verified_at IS NOT NULL`).
   Preview cannot deliver mail, so no test account can be verified and B's dog can never appear in
   A's feed (`count=16 seesB=false`). The harness cannot prove flow 7 until either email delivery
   exists on preview or the fixture sets `email_verified_at` on the isolated branch (a documented
   preview-only fixture, not done in this run).
3. **Swipe direction contract** is `like`/`pass`; the harness sent `right` → HTTP 400
   "direction must be 'like' or 'pass'". Corrected in the harness after this run; not re-run.

## Flow results (this run, `logs/run-e2e-1213.log`)
- **1** Registration + duplicate + **minor refusal**: PASS (minor refusal proven over HTTP).
- **2** Verification email: FAIL as a harness check — `mail_log.body` stores the link **redacted**
  (`?token=[redacted]`), so no token can be extracted. Delivery still NOT PROVEN (no key on preview).
- **3** Login: PASS, including lockout at attempt 6.
- **4** Password reset: not exercisable for the same redacted-body reason.
- **5** Dog profile create/edit/validation: PASS (name edit persists, validation copy French).
- **6** Photo upload: PASS as recorded — honest 503, `photo_url` stays NULL.
- **7** Discovery + match: **FAIL** — feed excludes B (unverified), swipe direction contract.
- **8–16**: **NOT RUN** (run stops at flow 7).
- **13** Screenshots: **NOT DONE**.

## English API strings — did they reach the screen? (`e2e-1612/FRENCH-API-STRINGS-OBSERVE.md`)
Determined by reading the client that consumes each endpoint. Nothing here was seen on screen in
this run; only the code path is proven, so every row is **unproven on screen**.

| file:line | reached screen? | where |
|---|---|---|
| match-api-handler.ts:163 "Please log in to continue." | unproven (code path renders it) | `src/routes/match.tsx:80` sets `error = disc.message` → rendered on /match |
| match-api-handler.ts:171 "We couldn't load the discovery feed…" | unproven (code path renders it) | same error state on /match |
| match-api-handler.ts:184/293 matches, conversations | unproven (code path renders it) | `match.matches.tsx:67`, `match.conversations.tsx:80` |
| match-api-handler.ts:205/235/256/316 swipe/edit/delete/start | no client render found | JSON body only |
| booking-api-handler.ts:197/308/319/356 | unproven (falls back to `message`) | `book.$providerId.tsx:325` prefers `messageFr`, else `message` |
| safety-api-handler.ts:112/124/169/202/235 | no client render found | `admin.moderation.tsx:153` shows `data.error` (code), not `message` |
| provider-api-handler.ts:99 | unproven (falls back to `message`) | `book.register.tsx:165` prefers `messageFr` |
| src/lib/safety-core.ts:219…630 | no client render found | returned to callers as a status code |
| src/lib/auth/deletion.ts:129 | no client render found | `/auth/delete-account` renders its own French error page |
| src/db/payments.ts:260 | no | no page calls `createMembershipCheckout`; only the server-fn route and tests |

## Hard limits respected
No production deploy, no `--prod`, no production env change, no Neon branch created or deleted,
no spend. Tokens are redacted by the app itself; cookies and connection strings were never logged.
