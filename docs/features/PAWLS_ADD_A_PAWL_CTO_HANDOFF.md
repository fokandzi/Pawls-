# Add a Pawl — CTO handoff

Spec: [PAWLS_ADD_A_PAWL.md](PAWLS_ADD_A_PAWL.md). Nothing here is pushed, merged,
deployed or applied to any shared database.

- **Branch:** `feature/add-a-pawl`, worktree `~/gta6-social/Pawls-add-a-pawl`.
- **Base:** `hardening/claude-parallel-security` at `43979de` (`origin/main` `bfc1eef`
  + 11 commits), because it holds the only safe test harness. Integrate the hardening
  branch first, or cherry-pick this onto whatever replaces it.
- **Migration:** `013_add_a_pawl.sql`, additive, three new tables. `010` stays
  reserved for the billing branch.

## Blockers before this can work in production

1. **Apply migration 013 BEFORE deploying the code.** `conversationsForUser` joins
   `pawl_friendships`, so without the table the conversation list and messaging
   return 503. Authentication is protected: its invitation hooks fail soft.
2. **`RESEND_API_KEY` is required.** Without email nobody can verify, and invitations
   need verified owners on both sides, so the feature stays inert. Setting the key is
   the existing O-list decision: unverified users lose login until they verify.
3. **Privacy policy and terms** do not mention friendships or invitations yet. This
   needs owner/legal wording.
4. **PostHog key:** events are no-ops until a real `phc_` key exists.

## Integration points

| Area | Change |
|---|---|
| `pawl-api-handler.ts` | New. `/pawl/:token`, `/pawl/:token/confirm`, `/api/pawl/*` |
| `src/lib/pawl-core.ts` | New. All state, authorization and continuity logic |
| `src/lib/pawl-pages.ts`, `src/lib/qr.ts` | New. Pre-SSR page; dependency-free QR (byte mode, level M, ≤106 bytes) |
| `src/routes/my-qr.tsx`, `friends.tsx` | New pages |
| `serve.ts`, `vercel-entry.ts`, `dev-api-plugin.ts` | Route `isPawlPath()` |
| `src/lib/message-core.ts` | Access is now match OR friendship; block rules unchanged |
| `src/auth-handler.ts` | Binds the invitation at register/blocked login; `authenticatedRedirect` after login/verify |
| `match-api-handler.ts` | Records the first friendship message |
| `rate-limit.ts` | `pawl-confirm` 30/h, `pawl-invite` 60/h per user |
| `src/test-support/pglite-db.ts` | Adds `sql.unsafe` so swipe code runs under test |

## Two traps, both found the hard way

- **One Set-Cookie per auth response.** `vercel-entry.ts` and `dev-api-plugin.ts` copy
  headers with `setHeader`, so a second cookie overwrites the session. That is why the
  invitation page, not login, clears `pawls_invite`. A test pins this.
- **Never `Referrer-Policy: no-referrer` on a page with forms.** Browsers then post
  `Origin: null` and CSRF refuses it. The page uses `same-origin`. Handler tests
  cannot see this; only a browser did.

## Continuity design

No redirect target is read from the client. The landing page sets an HttpOnly
`pawls_invite` cookie. Registration and proven logins copy it to
`pawl_pending_invites`, which survives a verification link opened on another device.
After authentication the path is rebuilt from the stored, validated token.

`pawl_invites.token` is stored in clear on purpose: it is shown to strangers and must
be re-displayable. See the migration header.

## Run and validate

```bash
node scripts/hermetic-test/run.mjs                               # all hermetic suites
node scripts/hermetic-test/run.mjs src/lib/add-a-pawl.test.ts    # this feature
node scripts/hermetic-test/preview.mjs                           # http://localhost:3000
DATABASE_URL='postgres://build:build@hermetic-sentinel.invalid/never' node_modules/.bin/vite build
```

Node 22.15+. Never plain `bun test`: four legacy suites write to the shared database.
The preview uses in-memory PGlite and prints verification links in its terminal;
login `lea@preview.example` / `preview-password`. `vite build` needs some
`DATABASE_URL` to exist, because handler modules call `sql()` on import; that one
never connects.

## Evidence

| Check | Result |
|---|---|
| Hermetic suites | 120 pass, 0 fail, 0 skip (5 files, hermetic: PGlite, no network) |
| Mutation checks on safety rules | 21/22 caught; the survivor removes an early return that the atomic INSERT also enforces |
| QR decoded by jsQR (independent) | 1,006/1,006, all versions, three host lengths |
| `vite build` | Passes; no `tsc` errors in feature files (others pre-exist) |
| Real browser, 390px mobile emulation | QR → scan → register → verify in a separate context with no cookie → same invitation → confirm → first Pawl → walk prompt → message → friend listed for inviter |

## Not verified

- A real email delivered by Resend. The verification link came from the mailer's dev
  output; everything after it was real.
- A physical phone camera scanning the screen. Decoding was tested in software only.
- A real Neon database, or **truly parallel** connections. PGlite has one connection,
  so concurrency tests interleave statements. Parallel safety rests on the UNIQUE
  constraint, which is standard Postgres, but it has not been run on Neon.
- The Vercel runtime. The adapter branch is wired and reviewed, not executed.
- The native iOS/Android wrappers, and `bun test`/`serve.ts` (Bun is not installed).
  The four legacy network suites were not run, by design.

## Known gaps

- No notification tells the inviter that someone confirmed.
- Report/block live on `/friends` and in the conversation, not on the invitation page.
- A database built from migrations alone lacks the original `dog_profiles` columns
  (they come from runtime DDL in `schema.ts`). Tests and preview add them; a fresh Neon
  preview branch made from migrations only will need the same.
- New strings use tutoiement, per the owner's voice decision, while the existing
  register and login pages still use vous.
