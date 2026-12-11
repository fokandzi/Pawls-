# Add a Pawl — CTO handoff

Spec: [PAWLS_ADD_A_PAWL.md](PAWLS_ADD_A_PAWL.md). Legal draft:
[PAWLS_ADD_A_PAWL_LEGAL_DRAFT.md](PAWLS_ADD_A_PAWL_LEGAL_DRAFT.md). Owner decisions:
[owner checklist](PAWLS_ADD_A_PAWL_OWNER_CHECKLIST.md). Token storage:
[comparison](PAWLS_ADD_A_PAWL_TOKEN_STORAGE.md). Deployed checks:
[preview checklist](PAWLS_ADD_A_PAWL_PREVIEW_CHECKLIST.md).

Nothing here is pushed, merged, deployed or applied to any shared database. The owner
approves each production step.

## What is in the branch

Worktree `~/gta6-social/Pawls-add-a-pawl`, branch `feature/add-a-pawl`. Base history:
`origin/main` (`bfc1eef`) → 11 hardening commits (to `43979de`) → the feature commits.

| Layer | Range | Contains |
|---|---|---|
| `origin/main` | up to `bfc1eef` | Login gate (`login-gate.ts`), session-only resend, verify and reset flows, safety and messaging |
| Inherited hardening | `bfc1eef..43979de` | Hermetic test runner and PGlite support, hashed single-use token handling, per-account login limit, rate-limit registry, deletion fixes, migrations 011 and 012 |
| Add a Pawl | `43979de..feature/add-a-pawl` | Everything listed below; migration 013 |

Migration `010` stays reserved for the billing branch. Ordering is by filename, so the
gap is harmless. Migration 013 needs only `users` and `dog_profiles`, so it does not
depend on 011 or 012.

**Five files are changed by both hardening and the feature**, so expect conflicts there if
the hardening commits are reworked: `src/auth-handler.ts`, `match-api-handler.ts`,
`src/lib/auth/rate-limit.ts`, `scripts/hermetic-test/run.mjs`,
`src/test-support/pglite-db.ts`.

The feature cannot be taken without hardening as it stands. It uses the `rateLimit` actions
and the test runner, and its `auth-handler.ts` edits sit on hardened code.

### Files needed for integration

New:
`pawl-api-handler.ts`, `src/lib/pawl-core.ts`, `src/lib/pawl-relationship.ts`,
`src/lib/pawl-pages.ts`, `src/lib/qr.ts`, `src/routes/friends.tsx`, `src/routes/my-qr.tsx`,
`src/db/migrations/013_add_a_pawl.sql`, `src/lib/add-a-pawl.test.ts`,
`src/lib/service-worker.test.ts`, `src/lib/integration-target-guard.test.ts`,
`scripts/hermetic-test/preview.mjs`, `scripts/hermetic-test/suites.mjs`,
`scripts/hermetic-test/bun-run.mjs`, `scripts/hermetic-test/bun-guard.ts`,
`scripts/integration/pawl-db-check.mjs`, `scripts/integration/target-guard.mjs`,
`scripts/integration/pg-db.mjs`, `docs/ROADMAP.md`, `docs/features/PAWLS_ADD_A_PAWL*.md`.

Changed:

| File | Change |
|---|---|
| `serve.ts`, `vercel-entry.ts`, `dev-api-plugin.ts` | Route `isPawlPath()` |
| `src/lib/message-core.ts` | Access is match OR friendship; friends get no location, and no hidden dog |
| `src/lib/safety-core.ts` | User and moderator blocks end the friendship; unblock sweeps first |
| `src/auth-handler.ts` | Invitation binding, `authenticatedRedirect`, `/auth/verification-request`, recovery forms |
| `src/lib/auth/pages.ts` | `pageShell` exported, `verificationRequestForm` |
| `src/lib/auth/rate-limit.ts` | `pawl-confirm` 30/h, `pawl-invite` 60/h, `verification-request` 3/h per address |
| `match-api-handler.ts` | Records the first friendship message |
| `public/sw.js` | Stores a public allowlist only. Affects the whole site: see Service worker |
| `src/routes/verify-email.tsx`, `login.tsx`, `register.tsx`, `match.my-dogs.tsx`, `match.conversations_.$id.tsx`, `src/lib/app-header.tsx` | UI entry points |
| `src/lib/i18n/fr.ts`, `en.ts` | Strings. `auth.err.unverifiedLoginBody` was reworded: existing users never received a link |
| `docs/auth-deletion-policy.md`, `scripts/hermetic-test/run.mjs`, `src/test-support/pglite-db.ts`, `package.json` | Policy row, suite registration, `sql.unsafe` for tests, `test:hermetic:bun` |

## Verification and existing accounts

**Inherited, unchanged:** `verificationGate` from Phase 2B, on `origin/main`. It reads
`RESEND_API_KEY` at request time:

- No key: unverified users may log in (`allow-unverified`), with the Match banner.
- Key set: unverified users are refused a session (`block-unverified`), with no deploy.

The session-only `/api/auth/resend-verification` is also inherited. It cannot help someone
who was refused a session, and that was the gap.

**Added:** `POST /auth/verification-request`, reached from the refused-login page, the
expired-link page and `/verify-email`. The answer is the same for unknown, verified, suspended
and unverified addresses. Only an unverified, unsuspended account gets mail. It only issues a
link: nothing marks an account verified except consuming that link.

**Email configuration found:** code reads `RESEND_API_KEY`, `RESEND_FROM` (or legacy
`MAIL_FROM`), `PUBLIC_SITE_URL`. No Pawls worktree has a `.env`, and this shell has none of them.
Vercel's values could not be read (expired token). Hardening's notes say the key is absent;
that was not re-verified. Sender-domain status (SPF/DKIM) is unknown. Verification emails are
English only.

**Impact of setting the key:** as of the 2026-10-28 audit every existing user was unverified.
All of them will be refused at login at that moment and must use the recovery link. Count them
first:

```sql
SELECT count(*) FILTER (WHERE email_verified_at IS NULL) AS unverified, count(*) AS total
FROM users WHERE is_test = false;
```

Whether to warn them by email beforehand is an owner decision. Nothing bulk-sends.

## Service worker

The site-wide worker on production stores every GET: private API responses, `/auth/me`, GET server
functions and private page HTML. The previous version of this branch excluded only `/api/` and
`/pawl/`, so `/auth/me`, `/book/my-bookings` and others could still be replayed offline after a logout.

It now stores only hashed assets, static images and a short list of public pages with no query string.
Everything else is left to the browser, including any route added later, and POST and cross-origin
requests are not touched. The cache family moved to `pawls-v3-`, so every older cache is removed at
activation, and only this build's cache is read, so a cache recreated by a retiring worker cannot be served.

**Behaviour change:** signed-in pages no longer open offline. Only public pages and assets do.

**Limit:** a client's old cache lasts until it next loads the site online with the new worker. It is
then removed. Nothing can reach a device that never comes back.

**Trap:** `vite.config.ts` replaces only the first `{{BUILD_TIME}}`, so never mention it in a comment
above `BUILD_VERSION`. A test pins this.

## Rollout

Migration before code is the required order. Code before migration is also safe: messaging,
matches, login, registration, block and unblock keep working, and only `/pawl/*` and
`/api/pawl/*` answer 503. That is tested. Only error 42P01 is tolerated; other database errors
still surface.

1. Integrate hardening, then the feature, onto a branch off current `main`.
2. Run the validation below on that branch.
3. Create a **Neon branch** of production and a preview pointed at it.
4. On the Neon branch, create the marker, then apply migrations with the guarded check (below).
   **Do not use `DATABASE_URL=<branch> bun run db:migrate` where a `.env` exists:** `migrate.ts` lets
   `.env` overwrite the explicit value, despite its comment, so it would migrate whatever `.env`
   names. Migrations run in filename order, including 011, which expires outstanding email tokens.
5. Confirm: `SELECT to_regclass('pawl_invites'), to_regclass('pawl_friendships'),
   to_regclass('pawl_pending_invites');` returns three names, and `schema_migrations` lists 013.
6. Run the concurrency check on the Neon branch (below). It must exit 0.
7. Follow the [preview checklist](PAWLS_ADD_A_PAWL_PREVIEW_CHECKLIST.md).
8. **Owner OK**, then migrate production, from a directory with no `.env`, or after confirming what
   it names. Additive and idempotent; a failed run can be re-run.
9. Deploy the code. Set `RESEND_API_KEY` and `RESEND_FROM` as a separate, deliberate step.

### Concurrency check

```bash
# On the disposable branch only, once, by hand:
#   CREATE TABLE pawls_itest_disposable (confirmed_by TEXT NOT NULL,
#     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
#   INSERT INTO pawls_itest_disposable (confirmed_by) VALUES ('<your name>');
PAWLS_ITEST_DATABASE_URL='<branch url>' node scripts/integration/pawl-db-check.mjs \
  --confirm-host=<branch host> --confirm-database=<database> \
  --i-created-this-database-to-be-destroyed \
  --target-holds-a-copy-of-real-users --apply-migrations
```

It never reads `DATABASE_URL` or `.env` as a target. It refuses with exit 2 on a missing or mismatched
confirmation, a production-like name, or a database configured here, and exit 3 without the marker, all
before writing. Real users are never touched: it writes `is_test` rows at `@pawls-itest.invalid` and
removes them. "Inconclusive" means a race never went both ways: raise `--rounds`. It proves nothing about
production. Do not run it against a shared database.

### Rollback

- **Code only (preferred):** redeploy the previous build. Tables stay and are ignored. Friends
  lose messaging until redeployed unless they also have a match; no data is lost.
- **Email:** removing `RESEND_API_KEY` returns login to `allow-unverified` immediately.
- **Tables:** only after a code rollback, and only with owner approval, because friendships are
  lost. Commands are in the header of migration 013. Also remove the row from
  `schema_migrations`, or a later run will skip 013.

## Traps

- **One Set-Cookie per auth response.** `vercel-entry.ts` and `dev-api-plugin.ts` copy headers with
  `setHeader`, so a second cookie overwrites the session. A test pins this.
- **Never `Referrer-Policy: no-referrer` on a page with forms.** Browsers post `Origin: null` and
  CSRF refuses it. Handler tests cannot see this; a browser did.
- `vite build` needs some `DATABASE_URL` to exist, because handler modules call `sql()` on import.
  Use the placeholder below. It never connects.
- A database built from migrations alone lacks the original `dog_profiles` columns (runtime DDL in
  `schema.ts`). A Neon branch of production is unaffected.

## Validation

```bash
node scripts/hermetic-test/run.mjs                         # all hermetic suites, Node 22.15+
node scripts/hermetic-test/bun-run.mjs                     # same suites under Bun, same isolation
node scripts/hermetic-test/preview.mjs                     # http://localhost:3000, in-memory DB
PAWLS_PREVIEW_FAKE_RESEND=1 node scripts/hermetic-test/preview.mjs   # production-mail behaviour
DATABASE_URL='postgres://build:build@hermetic-sentinel.invalid/never' node_modules/.bin/vite build
```

**Never `bun test` directly, even with a file name.** Bun loads `.env` itself and nothing blocks the
network, and four legacy suites write to the shared database. `bun-run.mjs` passes `--no-env-file`,
allowlists the environment and preloads `bun-guard.ts`, which refuses to start if a credential reached
the process or a network path is open. Preview logins:
`lea@preview.example` and `paul@preview.example` (unverified), password `preview-password`.

## Evidence

| Check | Result |
|---|---|
| Hermetic suites, Node | 158 pass, 0 fail, 7 files |
| Same suites, Bun 1.4.4 through `bun-run.mjs` | 158 pass, 0 fail, six runs in a row; 12/12 network and process paths refused. A canary `.env` and exported keys never reached the suite. `bun test` with the guard and that `.env` was refused, exit 2 |
| Concurrency, throwaway local PostgreSQL 18 on real parallel connections | 14 checks pass, 12 backends overlapping. Races went both ways. An active row beside a block occurred in real runs; every gate refused it and unblock swept it. See the limits below |
| Check can fail | 6 deliberate breakages (2 schema, 4 code) all detected, after 3 first survived and direct checks were added |
| Guard refusals | No target, `DATABASE_URL` only, mismatch, missing flag, configured database, no marker, no migrations: each refused before writing |
| Service worker, real Chrome | Old worker copied from pawls.club stored 8 private or per-user paths; after upgrade only `/` remained. After an account switch, offline: 6 private paths gave a network error, `/privacy` still served |
| Service worker suite | 8 tests run the real file. 9/9 deliberate breakages detected. It caught a real bug in the fix: a comment that would have left the cache unversioned |
| Mutation checks | 37 run, 36 caught; the survivor removes an early return that the atomic INSERT also enforces. Not re-run after the review fixes, which have their own tests |
| Independent code review | No Critical or High. Two Medium fixed. See below |
| QR decoded by jsQR | 1,006/1,006 (`qr.ts` unchanged since) |
| Production build | Passes; no `tsc` errors in feature files, others pre-exist |
| Neon driver | `NeonDbError` exposes `code`, which the 42P01 handling needs (type declaration read, not run against Neon) |
| Mobile browser, 390px, on final code, production-mail mode with Resend answered locally | New user (scan, register, verify in a cookie-less context, same invitation, confirm, first Pawl, walk draft, message). Block: 0 conversations, send 404. Unblock: 0 friends, send 404. Locked-out user: refused, new link, verified, signed in. French copy checked |

### Review findings

Fixed: hidden dog on the invitation page; service worker caching private responses (first pass
incomplete, see Service worker); misleading token comment; HEAD writes; hidden dog name in the blocked
list; concurrent rotate errors.

Accepted, for a decision:

- **Invitation tokens are stored in clear and act as bearer values. Not accepted: awaiting the owner.**
  A database leak or a posted screenshot lets a verified account become that owner's friend. An earlier
  note that hashing needs a server secret was wrong: the blocker is redisplaying the same QR. See
  [the comparison](PAWLS_ADD_A_PAWL_TOKEN_STORAGE.md). Option C changes 013, so decide before it ships.
- **Timing on `/auth/verification-request`.** Mail is sent only for a real unverified account, so
  latency differs, and a provider outage answers 503 for such an account. Same as password reset.
- **Lockout by exhausting the 3/h per-address limit.** An attacker can delay a victim's link by up
  to an hour.
- **A new QR reopens access for someone the owner removed**, if that person gets it. Intended: block
  remains the durable control, and the UI should not imply otherwise.
- **A planted `pawls_invite` cookie** can land a victim on an attacker's invitation after login.
  A friendship still needs an explicit tap.
- **A confirm racing a block** can leave an active row beside a block. All gates still refuse
  contact, and unblock sweeps it.

## Validation status

**Completed locally:** everything under Evidence. It proves application logic, schema and Bun
isolation. PostgreSQL there was a local throwaway, on `node-postgres`.

**Requires external access, not done:**

| Check | Needs |
|---|---|
| `pawl-db-check.mjs` on Neon, through the real `src/db.ts` | A Neon branch. The Neon HTTP driver path, its network allowlist and `q.transaction` have **never run**. The local run used an adapter, on PostgreSQL 18, which may not match Neon's version |
| Real Resend delivery, SPF and DKIM | A Resend account and sender; DNS shows neither is set up by default |
| Physical phone camera | A device and a preview. QR decoding was software only |
| Vercel runtime, one `Set-Cookie`, `no-store` | Restored Vercel access |
| Production variables, `RESEND_API_KEY` state | Restored Vercel access |
| Real worker upgrade on a deployed host | A deployment. Tested in real Chrome on localhost with the live file |

**Not covered anywhere:** native iOS/Android wrappers, and the `serve.ts` Bun server. `bun-run.mjs` runs
the test suites under Bun, not the server.

## Known gaps

- **No in-app notification.** The repository has no notification system, only an inert
  `onMessageEvent` hook, so the inviter learns of a connection only from `/friends`.
- Report and block live on `/friends`, not on the invitation page.
- `/friends` can undo blocks only for former friends. Matched users use the existing screens.
- Privacy and terms are unchanged. Nine owner decisions are listed in the legal draft. **Do not set a
  PostHog key before D3 is decided.**

## Integration checklist

1. [ ] Verify the export: `git bundle verify add-a-pawl.bundle` in a clone containing `bfc1eef`.
2. [ ] `git fetch add-a-pawl.bundle feature/add-a-pawl:feature/add-a-pawl`
3. [ ] Rebase onto current `main`; resolve the five overlap files above.
4. [ ] `node scripts/hermetic-test/run.mjs` passes; `vite build` passes.
5. [ ] Bun check: `node scripts/hermetic-test/bun-run.mjs`. Never `bun test` directly.
6. [ ] Owner: T1 token storage, in the [owner checklist](PAWLS_ADD_A_PAWL_OWNER_CHECKLIST.md). Option C
   changes migration 013, so this comes before any shared database sees it.
7. [ ] Run Rollout steps 3 to 7 on a Neon branch and preview, including the concurrency check.
8. [ ] Owner: the legal decisions, sending domain, unverified-user count, and whether to warn them.
9. [ ] Owner OK, then Rollout steps 8 and 9.
