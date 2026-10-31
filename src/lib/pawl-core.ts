/**
 * Add a Pawl — server-only core (docs/features/PAWLS_ADD_A_PAWL.md).
 *
 * The second way to connect on Pawls: two dogs meet in real life, one owner
 * shows a personal QR code, the other explicitly confirms. Friendship lives in
 * its own table and never touches swipes or matches.
 *
 * Rules enforced here, never in the client:
 *  - identity comes from the session; ownership is part of every query;
 *  - a visit creates nothing. Only confirmFriendship() writes a friendship, and
 *    only the authenticated handler of an explicit POST calls it;
 *  - the return path after authentication is DERIVED from a token that passed
 *    TOKEN_RE and a database lookup. No redirect target is ever read from the
 *    client, so there is nothing to turn into an open redirect;
 *  - public data is the explicit column list in publicInvite(): name, breed,
 *    photo. No owner details, bio or location of any kind;
 *  - same provenance + parity rules as match-core: real dogs only
 *    (is_demo=false, source='user'), verified owners, is_test parity.
 */
import { sql } from "../db";
import { trackServerEvent } from "./analytics";
import { writeAudit } from "./auth/ensure";
import { getCookie, requestIsSecure } from "./auth/session";
import { isMissingTable } from "./pawl-relationship";

const q = sql();

export const INVITE_COOKIE = "pawls_invite";
const INVITE_COOKIE_MAX_AGE = 7 * 24 * 60 * 60;
/** 24 random bytes, base64url: 192 bits, not enumerable. */
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

export function isInviteToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_RE.test(value);
}

function inviteCookie(value: string, maxAge: number, secure: boolean): string {
  return [
    `${INVITE_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}
export const setInviteCookie = (request: Request, token: string) =>
  inviteCookie(token, INVITE_COOKIE_MAX_AGE, requestIsSecure(request));
export const clearInviteCookie = (request: Request) => inviteCookie("", 0, requestIsSecure(request));

// ── Analytics: the funnel is scan -> signup -> confirmed friendship -> first
// message. Properties are a closed set: never a token, id, email or place.
export type PawlUserType = "anonymous" | "signed_in" | "new" | "existing";
export function trackPawl(
  event: "pawl_scan" | "pawl_signup" | "pawl_friendship_confirmed" | "pawl_first_message",
  userType: PawlUserType,
): Promise<void> {
  return trackServerEvent(event, { user_type: userType });
}

// ── Invitations: reading ────────────────────────────────────────────────────

export interface InviteRow {
  id: number;
  token: string;
  ownerUserId: number;
  dogId: number;
  dogName: string;
  breed: string | null;
  photoUrl: string | null;
  revoked: boolean;
  /** False when the dog or its owner can no longer be shown to anybody. */
  shareable: boolean;
  ownerIsTest: boolean;
}

/** The whole public surface of an invitation. Deliberately a short list. */
export interface PublicInvite {
  dogName: string;
  breed: string | null;
  photoUrl: string | null;
}
export const publicInvite = (i: InviteRow): PublicInvite => ({
  dogName: i.dogName,
  breed: i.breed,
  photoUrl: i.photoUrl,
});

export async function loadInvite(token: unknown): Promise<InviteRow | null> {
  if (!isInviteToken(token)) return null;
  const rows = await q`
    SELECT i.id, i.token, i.owner_user_id, i.dog_id, i.revoked_at,
           d.dog_name, d.breed, d.photo_url, d.profile_visibility, d.is_demo, d.source,
           o.email_verified_at, o.suspended_at, o.is_test
    FROM pawl_invites i
    JOIN dog_profiles d ON d.id = i.dog_id AND d.user_id = i.owner_user_id
    JOIN users o ON o.id = i.owner_user_id
    WHERE i.token = ${token}
    LIMIT 1
  `;
  const r = rows[0] as any;
  if (!r) return null;
  return {
    id: Number(r.id),
    token: String(r.token),
    ownerUserId: Number(r.owner_user_id),
    dogId: Number(r.dog_id),
    dogName: String(r.dog_name),
    breed: r.breed ?? null,
    photoUrl: r.photo_url ?? null,
    revoked: !!r.revoked_at,
    shareable:
      r.profile_visibility === "public" && !r.is_demo && r.source === "user" &&
      !!r.email_verified_at && !r.suspended_at,
    ownerIsTest: !!r.is_test,
  };
}

// ── Invitations: owner actions (ownership is in every query) ────────────────

export type InviteResult =
  | { ok: true; token: string; dogName: string }
  | { ok: false; status: number; error: string };

type OwnedDog = { dogName: string } | { error: InviteResult };

async function ownedShareableDog(userId: number, dogId: number): Promise<OwnedDog> {
  const rows = await q`
    SELECT d.dog_name, d.profile_visibility, u.email_verified_at
    FROM dog_profiles d JOIN users u ON u.id = d.user_id
    WHERE d.id = ${dogId} AND d.user_id = ${userId}
      AND d.is_demo = false AND d.source = ANY('{"user"}'::text[])
    LIMIT 1
  `;
  const r = rows[0] as any;
  // Same answer for "no such dog" and "another owner's dog".
  if (!r) return { error: { ok: false, status: 404, error: "DOG_NOT_FOUND" } };
  if (!r.email_verified_at) return { error: { ok: false, status: 403, error: "EMAIL_UNVERIFIED" } };
  if (r.profile_visibility !== "public") return { error: { ok: false, status: 409, error: "DOG_HIDDEN" } };
  return { dogName: String(r.dog_name) };
}

const newToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");

/** The dog's live invitation, created on first use. Safe to race. */
export async function getOrCreateInvite(userId: number, dogId: number): Promise<InviteResult> {
  const dog = await ownedShareableDog(userId, dogId);
  if ("error" in dog) return dog.error;
  await q`
    INSERT INTO pawl_invites (token, dog_id, owner_user_id)
    VALUES (${newToken()}, ${dogId}, ${userId})
    ON CONFLICT (dog_id) WHERE revoked_at IS NULL DO NOTHING
  `;
  const [row] = (await q`
    SELECT token FROM pawl_invites WHERE dog_id = ${dogId} AND revoked_at IS NULL LIMIT 1
  `) as any;
  if (!row) return { ok: false, status: 503, error: "INVITE_UNAVAILABLE" };
  return { ok: true, token: String(row.token), dogName: dog.dogName };
}

/** The old QR and link stop working in the same step the new ones appear. */
export async function rotateInvite(userId: number, dogId: number): Promise<InviteResult> {
  const dog = await ownedShareableDog(userId, dogId);
  if ("error" in dog) return dog.error;
  const token = newToken();
  try {
    await q.transaction((tx) => [
      tx`UPDATE pawl_invites SET revoked_at = NOW()
         WHERE dog_id = ${dogId} AND owner_user_id = ${userId} AND revoked_at IS NULL`,
      tx`INSERT INTO pawl_invites (token, dog_id, owner_user_id) VALUES (${token}, ${dogId}, ${userId})`,
    ]);
  } catch (err) {
    // A concurrent rotate won the live slot: the old code is dead either way.
    if ((err as { code?: unknown } | null)?.code === "23505") return getOrCreateInvite(userId, dogId);
    throw err;
  }
  writeAudit(userId, "pawl_invite_rotated", { dog_id: dogId });
  return { ok: true, token, dogName: dog.dogName };
}

export async function revokeInvite(userId: number, dogId: number): Promise<{ ok: boolean; status: number; error?: string }> {
  const owned = await q`SELECT 1 FROM dog_profiles WHERE id = ${dogId} AND user_id = ${userId} LIMIT 1`;
  if (!owned.length) return { ok: false, status: 404, error: "DOG_NOT_FOUND" };
  await q`
    UPDATE pawl_invites SET revoked_at = NOW()
    WHERE dog_id = ${dogId} AND owner_user_id = ${userId} AND revoked_at IS NULL
  `;
  writeAudit(userId, "pawl_invite_revoked", { dog_id: dogId });
  return { ok: true, status: 200 };
}

// ── Relationship state ──────────────────────────────────────────────────────

const pair = (a: number, b: number) => (a < b ? [a, b] : [b, a]);

async function blockedEitherWay(a: number, b: number): Promise<boolean> {
  const rows = await q`
    SELECT 1 FROM blocks
    WHERE (blocker_user_id = ${a} AND blocked_user_id = ${b})
       OR (blocker_user_id = ${b} AND blocked_user_id = ${a})
    LIMIT 1
  `;
  return rows.length > 0;
}

/**
 * Can this viewer use this invitation? "unavailable" deliberately covers block
 * (either direction), test-parity mismatch, a dog made private and a removal by
 * the inviter: the visitor is told the invitation cannot be used, never why.
 */
export type InviteState = "ready" | "already" | "self" | "unavailable";

export async function inviteStateFor(invite: InviteRow, viewerId: number, viewerIsTest: boolean): Promise<InviteState> {
  if (invite.ownerUserId === viewerId) return "self";
  if (await blockedEitherWay(viewerId, invite.ownerUserId)) return "unavailable";
  const [low, high] = pair(viewerId, invite.ownerUserId);
  const [row] = (await q`
    SELECT f.state, f.removed_by_user_id, f.removed_at, i.created_at AS invite_created_at
    FROM pawl_invites i
    LEFT JOIN pawl_friendships f ON f.user_low_id = ${low} AND f.user_high_id = ${high}
    WHERE i.id = ${invite.id}
  `) as any;
  if (row?.state === "active") return "already";
  if (!invite.shareable || invite.ownerIsTest !== viewerIsTest) return "unavailable";
  if (
    row?.state === "removed" &&
    Number(row.removed_by_user_id) === invite.ownerUserId &&
    new Date(row.removed_at) >= new Date(row.invite_created_at)
  ) {
    return "unavailable";
  }
  return "ready";
}

export type ConfirmResult =
  | { status: "created"; isNewAccount: boolean; firstPawl: boolean }
  | { status: "already" | "self" | "unavailable" | "invalid" | "revoked" };

/**
 * The only writer of friendships, and a single atomic statement:
 *  - the canonical pair + ON CONFLICT make concurrent and mirrored confirmations
 *    resolve to one row, whichever request wins;
 *  - invitation, dog, owner and block conditions are re-evaluated inside the
 *    INSERT, so nothing is decided on a stale read;
 *  - a removed friendship comes back only if the inviter did not remove this
 *    person, or issued a new QR after removing them.
 */
export async function confirmFriendship(viewerId: number, viewerIsTest: boolean, token: unknown): Promise<ConfirmResult> {
  const invite = await loadInvite(token);
  if (!invite) return { status: "invalid" };
  if (invite.revoked) return { status: "revoked" };
  const state = await inviteStateFor(invite, viewerId, viewerIsTest);
  if (state !== "ready") return { status: state };

  const [pending] = (await q`
    SELECT is_new_account FROM pawl_pending_invites
    WHERE user_id = ${viewerId} AND invite_id = ${invite.id}
  `) as any;
  const isNewAccount = !!pending?.is_new_account;

  const inserted = await q`
    INSERT INTO pawl_friendships
      (user_low_id, user_high_id, inviter_user_id, inviter_dog_id, invite_id, joined_new_account)
    SELECT LEAST(${viewerId}::int, i.owner_user_id), GREATEST(${viewerId}::int, i.owner_user_id),
           i.owner_user_id, i.dog_id, i.id, ${isNewAccount}::boolean
    FROM pawl_invites i
    JOIN dog_profiles d ON d.id = i.dog_id AND d.user_id = i.owner_user_id
    JOIN users o ON o.id = i.owner_user_id
    WHERE i.id = ${invite.id}
      AND i.revoked_at IS NULL
      AND i.owner_user_id <> ${viewerId}
      AND d.profile_visibility = 'public' AND d.is_demo = false AND d.source = ANY('{"user"}'::text[])
      AND o.email_verified_at IS NOT NULL AND o.suspended_at IS NULL AND o.is_test = ${viewerIsTest}
      AND NOT EXISTS (
        SELECT 1 FROM blocks b
        WHERE (b.blocker_user_id = ${viewerId} AND b.blocked_user_id = i.owner_user_id)
           OR (b.blocker_user_id = i.owner_user_id AND b.blocked_user_id = ${viewerId})
      )
    ON CONFLICT (user_low_id, user_high_id) DO UPDATE
      SET state = 'active', confirmed_at = NOW(), removed_at = NULL, removed_by_user_id = NULL,
          inviter_user_id = EXCLUDED.inviter_user_id, inviter_dog_id = EXCLUDED.inviter_dog_id,
          invite_id = EXCLUDED.invite_id
      WHERE pawl_friendships.state = 'removed'
        AND (pawl_friendships.removed_by_user_id IS DISTINCT FROM EXCLUDED.inviter_user_id
             OR pawl_friendships.removed_at < (SELECT created_at FROM pawl_invites WHERE id = EXCLUDED.invite_id))
    RETURNING id
  `;
  if (!inserted.length) {
    const after = await inviteStateFor(invite, viewerId, viewerIsTest);
    return { status: after === "already" ? "already" : "unavailable" };
  }

  await q`DELETE FROM pawl_pending_invites WHERE user_id = ${viewerId}`;
  const [{ count }] = (await q`
    SELECT count(*)::int AS count FROM pawl_friendships
    WHERE state = 'active' AND (user_low_id = ${viewerId} OR user_high_id = ${viewerId})
  `) as any;
  writeAudit(viewerId, "pawl_friendship_confirmed", { friendship_id: Number((inserted[0] as any).id) });
  await trackPawl("pawl_friendship_confirmed", isNewAccount ? "new" : "existing");
  return { status: "created", isNewAccount, firstPawl: Number(count) === 1 };
}

// ── Friends list and removal ────────────────────────────────────────────────

export interface FriendRow {
  friendship_id: number;
  other_user_id: number;
  owner_name: string | null;
  dog_id: number | null;
  dog_name: string | null;
  breed: string | null;
  photo_url: string | null;
  confirmed_at: string;
}

export async function friendsForUser(userId: number, userIsTest: boolean): Promise<FriendRow[]> {
  const rows = await q`
    SELECT f.id AS friendship_id, f.confirmed_at, u.id AS other_user_id, u.name AS owner_name,
           d.id AS dog_id, d.dog_name, d.breed, d.photo_url
    FROM pawl_friendships f
    JOIN users u ON u.id = CASE WHEN f.user_low_id = ${userId} THEN f.user_high_id ELSE f.user_low_id END
    LEFT JOIN LATERAL (
      SELECT id, dog_name, breed, photo_url FROM dog_profiles
      WHERE user_id = u.id AND is_demo = false AND source = ANY('{"user"}'::text[])
        AND profile_visibility = 'public'
      ORDER BY id ASC LIMIT 1
    ) d ON true
    WHERE (f.user_low_id = ${userId} OR f.user_high_id = ${userId})
      AND f.state = 'active'
      AND u.is_test = ${userIsTest}
      AND u.suspended_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM blocks b
        WHERE (b.blocker_user_id = ${userId} AND b.blocked_user_id = u.id)
           OR (b.blocker_user_id = u.id AND b.blocked_user_id = ${userId})
      )
    ORDER BY f.confirmed_at DESC
  `;
  return (rows as any[]).map((r) => ({
    friendship_id: Number(r.friendship_id),
    other_user_id: Number(r.other_user_id),
    owner_name: r.owner_name ?? null,
    dog_id: r.dog_id === null || r.dog_id === undefined ? null : Number(r.dog_id),
    dog_name: r.dog_name ?? null,
    breed: r.breed ?? null,
    photo_url: r.photo_url ?? null,
    confirmed_at: String(r.confirmed_at),
  }));
}

/**
 * People this user blocked after a friendship, so a block made from /friends can
 * be undone (the unblock itself goes through the existing safety endpoint).
 */
export async function blockedFormerFriends(userId: number): Promise<{ other_user_id: number; name: string | null }[]> {
  const rows = await q`
    SELECT u.id AS other_user_id, COALESCE(d.dog_name, u.name) AS name
    FROM blocks b
    JOIN users u ON u.id = b.blocked_user_id
    JOIN pawl_friendships f
      ON f.user_low_id = LEAST(${userId}::int, u.id) AND f.user_high_id = GREATEST(${userId}::int, u.id)
    LEFT JOIN LATERAL (
      SELECT dog_name FROM dog_profiles
      WHERE user_id = u.id AND is_demo = false AND source = ANY('{"user"}'::text[])
        AND profile_visibility = 'public'
      ORDER BY id ASC LIMIT 1
    ) d ON true
    WHERE b.blocker_user_id = ${userId}
    ORDER BY b.id DESC
  `;
  return (rows as any[]).map((r) => ({ other_user_id: Number(r.other_user_id), name: r.name ?? null }));
}

/** Either side may remove. Someone else's friendship looks like a missing one. */
export async function removeFriendship(userId: number, friendshipId: number): Promise<{ ok: boolean; status: number; error?: string }> {
  const updated = await q`
    UPDATE pawl_friendships
    SET state = 'removed', removed_at = NOW(), removed_by_user_id = ${userId}
    WHERE id = ${friendshipId} AND state = 'active'
      AND (user_low_id = ${userId} OR user_high_id = ${userId})
    RETURNING id
  `;
  if (!updated.length) return { ok: false, status: 404, error: "FRIENDSHIP_NOT_FOUND" };
  writeAudit(userId, "pawl_friendship_removed", { friendship_id: friendshipId });
  return { ok: true, status: 200 };
}

/** Funnel end: fires once per friendship, on the first message of either owner. */
export async function noteFirstPawlMessage(senderUserId: number, conversationId: number): Promise<void> {
  try {
    const rows = await q`
      UPDATE pawl_friendships f
      SET first_message_at = NOW()
      FROM conversation_participants other
      WHERE other.conversation_id = ${conversationId}
        AND other.user_id <> ${senderUserId}
        AND f.state = 'active'
        AND f.first_message_at IS NULL
        AND f.user_low_id = LEAST(${senderUserId}::int, other.user_id)
        AND f.user_high_id = GREATEST(${senderUserId}::int, other.user_id)
      RETURNING f.joined_new_account
    `;
    if (rows.length) await trackPawl("pawl_first_message", (rows[0] as any).joined_new_account ? "new" : "existing");
  } catch (err) {
    if (!isMissingTable(err)) console.error("[pawl] first-message note failed (non-fatal)", err);
  }
}

// ── Invitation continuity through authentication ────────────────────────────
// Everything below sits inside the login, registration and verification paths,
// so a failure here is logged and never allowed to break authentication.

async function inviteFromCookie(request: Request): Promise<InviteRow | null> {
  const token = getCookie(request, INVITE_COOKIE);
  return token ? loadInvite(token) : null;
}

/**
 * Bind an invitation to an account whose ownership has been proved. Called on
 * an unverified account too: that is what survives a change of device.
 */
export async function bindInvite(userId: number, inviteId: number, isNewAccount: boolean): Promise<void> {
  await q`
    INSERT INTO pawl_pending_invites (user_id, invite_id, is_new_account)
    VALUES (${userId}, ${inviteId}, ${isNewAccount})
    ON CONFLICT (user_id) DO UPDATE
      SET invite_id = EXCLUDED.invite_id, redirected_at = NULL,
          is_new_account = pawl_pending_invites.is_new_account OR EXCLUDED.is_new_account
  `;
}

/** bindInvite for the invitation held in this browser (registration, login). */
export async function bindCookieInvite(request: Request, userId: number, isNewAccount: boolean): Promise<void> {
  try {
    const invite = await inviteFromCookie(request);
    if (!invite) return;
    await bindInvite(userId, invite.id, isNewAccount);
    if (isNewAccount) await trackPawl("pawl_signup", "new");
  } catch (err) {
    if (!isMissingTable(err)) console.error("[pawl] invite bind failed (non-fatal)", err);
  }
}

/**
 * Where a freshly authenticated user should land, if an invitation is waiting.
 * Pending row first (it survives a device change), then this browser's cookie.
 * The pending row is followed once and the invitation page clears the cookie,
 * so a dismissed invitation does not hijack later logins. The row itself stays until
 * confirmation because it carries `is_new_account`.
 */
export async function resumeInvitePath(request: Request, userId: number): Promise<string | null> {
  try {
    const pending = await q`
      UPDATE pawl_pending_invites p SET redirected_at = NOW()
      FROM pawl_invites i
      WHERE p.user_id = ${userId} AND p.redirected_at IS NULL AND i.id = p.invite_id
      RETURNING i.token
    `;
    if (pending.length) return `/pawl/${(pending[0] as any).token}`;
    const invite = await inviteFromCookie(request);
    return invite ? `/pawl/${invite.token}` : null;
  } catch (err) {
    if (!isMissingTable(err)) console.error("[pawl] invite resume failed (non-fatal)", err);
    return null;
  }
}
