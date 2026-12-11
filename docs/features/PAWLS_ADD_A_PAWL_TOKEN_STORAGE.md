# Add a Pawl — invitation token storage

**Status: owner decision required. Nothing here is implemented.** The code still stores tokens
in clear. That is neither approved nor silently changed.

## Correction

Earlier notes said hashing the token needs a server secret. That was wrong. These tokens are 192
random bits, so a plain SHA-256 digest stored in the database cannot be reversed or guessed, with
no secret, salt or slow hash. `email_tokens` already works this way.

The real difficulty is different: **a digest cannot be turned back into the token, and the
approved product shows the same QR again.**

## Why the same QR matters

The spec says: "One reusable QR per dog, valid until rotated or revoked, so it works for several
owners at the same park." Two code paths need the raw token after it was created:

| Path | Needs the token because |
|---|---|
| `getOrCreateInvite` (`src/lib/pawl-core.ts`) | `/my-qr` rebuilds the QR and link on every visit, on any device |
| `resumeInvitePath` (`src/lib/pawl-core.ts`) | Sends a just-verified user to `/pawl/<token>`, possibly on another device than the scan |

Scanning and confirming do not need it: the token arrives in the URL, so a digest lookup is enough.

## Options

| | A. Clear (current) | B. Digest only, regenerate | C. Digest + encrypted copy |
|---|---|---|---|
| Stored | `token` | `token_digest` | `token_digest`, `token_ciphertext` |
| Same QR on any device, any time | Yes | **No** | Yes |
| Database read leak yields working invitations | **Yes** | No | No, without the key |
| New production secret | No | No | **Yes**, one |
| Product change | None | **Yes** | None |
| Migration 013 change | None | Small | Small |
| Code change | None | `/my-qr` flow, a new session-based resume route, copy | One small crypto helper, four functions in `pawl-core.ts` |
| If the key is lost | n/a | n/a | Scans still work. Old codes cannot be redisplayed, so owners must replace them |

**Why B changes the product.** Without the raw token, reopening `/my-qr` can only do one of these:

- Issue a replacement, which kills the code already shared with other owners.
- Remember the link on that device, so a new phone or cleared storage shows no code.
- Keep several live codes per dog. Merely opening the page would then create a code that someone
  removed by the owner has never been refused on, weakening the rule that "only a new QR" reopens
  access, and the one-live-code constraint would go.

B also needs `resumeInvitePath` rebuilt around the session, because no URL can be derived.

**Rejected variant:** deriving each token as an HMAC of a stored nonce. It is about as small as C,
but changing the key changes every QR, including ones already shared.

## What each option does not protect

C and B both protect against someone who can read the database or a copy of it, including a Neon
branch of production, which the rollout itself creates. Neither protects against:

- a screenshot or forwarded link, which remains the main practical exposure (rotate or revoke);
- URLs in hosting logs (legal draft D7);
- an attacker who controls the running application. Under C, the database plus the key is enough.

The clear option's impact is bounded: a stolen token lets a verified account befriend that owner,
which opens messaging and shows their name, with no owner approval. It signs nobody in. However, it
turns read-only database access into the ability to reach people, which is why it is worth closing.

## Recommendation: C

It is the smallest design that closes the database-leak risk and keeps the approved experience.

- `token_digest TEXT NOT NULL UNIQUE`, using the existing `sha256Hex`.
- `token_ciphertext TEXT NOT NULL`: AES-256-GCM with `node:crypto`, a fresh random 96-bit nonce per
  token, and the owner and dog ids as additional data, so a ciphertext cannot be moved to another row.
- One secret, `PAWL_INVITE_TOKEN_KEY` (32 random bytes), set per Vercel environment. Preview never
  shares the production key.
- Scan and confirm use the digest and never read the key. Redisplay and resume decrypt. A missing
  key answers 503 on `/api/pawl/invite` and skips the resume redirect; login is unaffected.
- A key can be replaced by re-encrypting rows, with no QR changing. If database and key both leak,
  rotate every code.

**Timing:** migration 013 has reached no shared database, so it can simply be edited now. After it
ships, this needs a backfill migration and a window where both columns exist.

**Before implementing:** add tests that the raw token appears in no column, that a copied ciphertext
fails to decrypt, and that scanning works with no key. Run `scripts/integration/pawl-db-check.mjs`
again, because the rotation and first-use paths change.

## Decision

| Choice | Means |
|---|---|
| **C (recommended)** | Approve one new production secret. Same experience. Do this before 013 ships |
| A | The owner accepts in writing that a database leak exposes working invitations |
| B | The owner accepts that the same QR can no longer be shown again |
