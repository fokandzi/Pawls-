-- Add a Pawl (docs/features/PAWLS_ADD_A_PAWL.md): personal QR invitations and
-- friendships between owners who met in real life.
--
-- Friendship is its own relationship. It never writes to swipes or matches and
-- says nothing about breeding interest.
--
-- pawl_invites
--   One live invitation per dog (partial unique index), shared many times.
--   `token` is stored as-is, unlike email_tokens, because the owner must be able
--   to re-display the same QR and shows it to strangers on purpose. It is still a
--   bearer value: any verified account holding it can become that owner's friend,
--   which opens messaging and shows the owner's name, with no further approval
--   from the owner. It signs nobody in. Rotate or revoke to end a leaked token.
--   Storage is an open owner decision: docs/features/PAWLS_ADD_A_PAWL_TOKEN_STORAGE.md
--   Revoke = set revoked_at. Rotate = revoke + insert a new row.
--
-- pawl_friendships
--   Canonical pair (user_low_id < user_high_id, UNIQUE): one row per pair, in
--   either direction, whatever the number of scans or concurrent confirmations.
--   The CHECK also makes a self-friendship impossible at the database level.
--   Removal is a state change, so the remover is remembered: someone removed by
--   the inviter cannot walk back in through the same old QR.
--
-- pawl_pending_invites
--   Server-side continuity. The verification email is often opened in another
--   browser or a mail-app webview, where the invitation cookie does not exist,
--   so the invitation is bound to the new account.
--
-- All statements are additive and idempotent. No existing table is altered.
-- Rollback (feature off, data lost):
--   DROP TABLE IF EXISTS pawl_pending_invites
--   DROP TABLE IF EXISTS pawl_friendships
--   DROP TABLE IF EXISTS pawl_invites

CREATE TABLE IF NOT EXISTS pawl_invites (
  id            SERIAL PRIMARY KEY,
  token         TEXT NOT NULL UNIQUE,
  dog_id        INTEGER NOT NULL REFERENCES dog_profiles(id) ON DELETE CASCADE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at    TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pawl_invites_live_dog
  ON pawl_invites (dog_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_pawl_invites_owner ON pawl_invites (owner_user_id);

CREATE TABLE IF NOT EXISTS pawl_friendships (
  id                 SERIAL PRIMARY KEY,
  user_low_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_high_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  inviter_user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  inviter_dog_id     INTEGER REFERENCES dog_profiles(id) ON DELETE SET NULL,
  invite_id          INTEGER REFERENCES pawl_invites(id) ON DELETE SET NULL,
  state              TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','removed')),
  joined_new_account BOOLEAN NOT NULL DEFAULT false,
  confirmed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  removed_at         TIMESTAMPTZ,
  removed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  first_message_at   TIMESTAMPTZ,
  CHECK (user_low_id < user_high_id),
  UNIQUE (user_low_id, user_high_id)
);

CREATE INDEX IF NOT EXISTS idx_pawl_friendships_high ON pawl_friendships (user_high_id);

CREATE TABLE IF NOT EXISTS pawl_pending_invites (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  invite_id      INTEGER NOT NULL REFERENCES pawl_invites(id) ON DELETE CASCADE,
  is_new_account BOOLEAN NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  redirected_at  TIMESTAMPTZ
);
