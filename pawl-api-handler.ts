/**
 * Add a Pawl — native HTTP surface (pre-SSR, wired in serve.ts, vercel-entry.ts
 * and dev-api-plugin.ts, same pattern as match-api-handler.ts).
 *
 *   GET  /pawl/:token             invitation page (state depends on the viewer)
 *   POST /pawl/:token/confirm     the explicit confirmation
 *   POST /api/pawl/invite         { dogId } -> { url, qrSvg, dogName }, get or create
 *   POST /api/pawl/invite/rotate  { dogId } -> same, with a new token
 *   POST /api/pawl/invite/revoke  { dogId } -> { ok }
 *   GET  /api/pawl/friends        -> { friends, blocked }
 *   POST /api/pawl/friends/remove { friendshipId } -> { ok }
 *   POST /api/pawl/conversation   { otherUserId, draft? } -> 303 to the thread
 *
 * A GET never creates a relationship. POSTs require a same-site Origin/Referer.
 * Identity comes from the session; every read and write of a friendship or an
 * invitation is scoped to it.
 */
import { assertSameOrigin } from "./src/lib/auth/csrf";
import { rateLimit } from "./src/lib/auth/rate-limit";
import { getCookie, getSessionUser, type SessionUser } from "./src/lib/auth/session";
import { errorPage, pageLang, rateLimitPage } from "./src/lib/auth/pages";
import { sql } from "./src/db";
import { qrSvg } from "./src/lib/qr";
import { getOrCreateConversation } from "./src/lib/message-core";
import {
  bindInvite,
  blockedFormerFriends,
  clearInviteCookie,
  confirmFriendship,
  INVITE_COOKIE,
  friendsForUser,
  getOrCreateInvite,
  inviteStateFor,
  loadInvite,
  publicInvite,
  removeFriendship,
  revokeInvite,
  rotateInvite,
  setInviteCookie,
  trackPawl,
  type InviteResult,
} from "./src/lib/pawl-core";
import { pawlPage, type PawlPageState } from "./src/lib/pawl-pages";

const NO_STORE = "no-store, max-age=0, must-revalidate";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": NO_STORE },
  });
}
const unauthenticated = () => json({ ok: false, error: "UNAUTHENTICATED" }, 401);
function seeOther(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": NO_STORE } });
}
function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const ct = (request.headers.get("content-type") ?? "").toLowerCase();
    if (ct.includes("application/json")) {
      const parsed = await request.json();
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    }
    return Object.fromEntries((await request.formData()).entries());
  } catch {
    return {};
  }
}
async function isTestUser(userId: number): Promise<boolean> {
  const [row] = await sql()`SELECT is_test FROM users WHERE id = ${userId}`;
  return !!(row as any)?.is_test;
}

export function isPawlPath(pathname: string): boolean {
  return pathname.startsWith("/pawl/") || pathname.startsWith("/api/pawl/");
}

export async function handlePawlRequest(request: Request): Promise<Response> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return json({ ok: false, error: "bad request" }, 400);
  }
  const page = url.pathname.match(/^\/pawl\/([^/]+)(\/confirm)?$/);
  try {
    if (page) {
      if (page[2]) {
        return request.method === "POST"
          ? await handleConfirm(request, page[1])
          : json({ ok: false, error: "POST required" }, 405);
      }
      return request.method === "GET" || request.method === "HEAD"
        ? await handleInvitePage(request, url, page[1])
        : json({ ok: false, error: "GET required" }, 405);
    }
    return await handleApi(request, url);
  } catch (err) {
    console.error("[pawl] request failed", err);
    if (page) {
      return errorPage(request, { titleKey: "auth.err.serverTitle", bodyKey: "auth.err.serverBody", status: 503 });
    }
    return json({ ok: false, error: "DB_UNAVAILABLE" }, 503);
  }
}

// ── The invitation page ─────────────────────────────────────────────────────

async function handleInvitePage(request: Request, url: URL, token: string): Promise<Response> {
  const lang = await pageLang(request);
  let viewer: SessionUser | null = null;
  const show = (state: PawlPageState, status = 200) => {
    const res = pawlPage(lang, token, state, status);
    // Signed in means the invitation has done its job of surviving the login.
    if (viewer && getCookie(request, INVITE_COOKIE)) res.headers.append("Set-Cookie", clearInviteCookie(request));
    return res;
  };

  viewer = await getSessionUser(request).catch(() => null);
  const invite = await loadInvite(token);
  if (!invite) return show({ kind: "invalid" }, 404);
  if (invite.revoked) return show({ kind: "revoked" }, 410);

  const added = url.searchParams.get("added") === "1";
  const isGet = request.method === "GET";
  if (!added && isGet) await trackPawl("pawl_scan", viewer ? "signed_in" : "anonymous");

  if (!viewer) {
    if (!invite.shareable) return show({ kind: "unavailable" }, 404);
    const res = show({ kind: "anonymous", dog: publicInvite(invite) });
    res.headers.append("Set-Cookie", setInviteCookie(request, invite.token));
    return res;
  }

  const state = await inviteStateFor(invite, viewer.id, await isTestUser(viewer.id));
  if (state === "unavailable") return show({ kind: "unavailable" }, 404);
  if (state === "self") return show({ kind: "self" });
  if (state === "already") {
    // A dog hidden since (or a suspended owner) stops showing here too.
    if (!invite.shareable) return show({ kind: "unavailable" }, 404);
    return show({
      kind: "connected",
      dog: publicInvite(invite),
      otherUserId: invite.ownerUserId,
      justAdded: added,
      firstPawl: added && url.searchParams.get("first") === "1",
    });
  }
  if (!viewer.emailVerified) {
    // Keep the invitation with the account: the verification link may be opened
    // somewhere this browser's cookie does not exist.
    if (isGet) await bindInvite(viewer.id, invite.id, false);
    return show({ kind: "verify", dog: publicInvite(invite), email: viewer.email });
  }
  return show({ kind: "ready", dog: publicInvite(invite) });
}

// ── Explicit confirmation ───────────────────────────────────────────────────

async function handleConfirm(request: Request, token: string): Promise<Response> {
  const csrf = assertSameOrigin(request);
  if (!csrf.ok) {
    return errorPage(request, { titleKey: "auth.err.blocked", bodyKey: "auth.err.blockedBody", status: 403 });
  }
  const back = `/pawl/${encodeURIComponent(token)}`;
  const viewer = await getSessionUser(request).catch(() => null);
  // The invitation page explains what is missing; nothing is written here.
  if (!viewer || !viewer.emailVerified) return seeOther(back);
  const limited = await rateLimit("pawl-confirm", `u${viewer.id}`);
  if (limited.limited) return rateLimitPage(request, limited.retryAfterSeconds);

  const result = await confirmFriendship(viewer.id, await isTestUser(viewer.id), token);
  if (result.status === "created") {
    return seeOther(`${back}?added=1${result.firstPawl ? "&first=1" : ""}`);
  }
  return seeOther(back);
}

// ── JSON API ────────────────────────────────────────────────────────────────

function inviteResponse(request: Request, result: InviteResult): Response {
  if (!result.ok) return json(result, result.status);
  const inviteUrl = `${new URL(request.url).origin}/pawl/${result.token}`;
  return json({ ok: true, url: inviteUrl, qrSvg: qrSvg(inviteUrl), dogName: result.dogName });
}

const POST_PATHS = [
  "/api/pawl/invite",
  "/api/pawl/invite/rotate",
  "/api/pawl/invite/revoke",
  "/api/pawl/friends/remove",
  "/api/pawl/conversation",
];

async function handleApi(request: Request, url: URL): Promise<Response> {
  const path = url.pathname;
  const user = await getSessionUser(request).catch(() => null);

  if (path === "/api/pawl/friends" && request.method === "GET") {
    if (!user) return unauthenticated();
    return json({
      friends: await friendsForUser(user.id, await isTestUser(user.id)),
      blocked: await blockedFormerFriends(user.id),
    });
  }

  if (!POST_PATHS.includes(path)) return json({ ok: false, error: "Not found" }, 404);
  if (request.method !== "POST") return json({ ok: false, error: "POST required" }, 405);
  const csrf = assertSameOrigin(request);
  if (!csrf.ok) return json({ ok: false, error: csrf.error }, 403);
  if (!user) return unauthenticated();
  const body = await readBody(request);

  if (path === "/api/pawl/friends/remove") return removeFriend(user, body);
  if (path === "/api/pawl/conversation") return openConversation(request, user, body);

  const limited = await rateLimit("pawl-invite", `u${user.id}`);
  if (limited.limited) return json({ ok: false, error: "RATE_LIMITED" }, 429);
  const dogId = num(body.dogId);
  if (dogId === null) return json({ ok: false, error: "dogId is required" }, 400);
  if (path === "/api/pawl/invite") return inviteResponse(request, await getOrCreateInvite(user.id, dogId));
  if (path === "/api/pawl/invite/rotate") return inviteResponse(request, await rotateInvite(user.id, dogId));
  const revoked = await revokeInvite(user.id, dogId);
  return json(revoked, revoked.status);
}

async function removeFriend(user: SessionUser, body: Record<string, unknown>): Promise<Response> {
  const friendshipId = num(body.friendshipId);
  if (friendshipId === null) return json({ ok: false, error: "friendshipId is required" }, 400);
  const result = await removeFriendship(user.id, friendshipId);
  return json(result, result.status);
}

/**
 * Message / plan a walk. A form post so the no-JS success page can use it too.
 * Access is decided by the existing messaging gate, which requires a live match
 * or friendship and no block. `draft` picks one of our own prompts by name.
 */
async function openConversation(
  request: Request,
  user: SessionUser,
  body: Record<string, unknown>,
): Promise<Response> {
  const otherUserId = num(body.otherUserId);
  if (otherUserId === null) return json({ ok: false, error: "otherUserId is required" }, 400);
  const limited = await rateLimit("conversation-start", `u${user.id}`);
  if (limited.limited) return rateLimitPage(request, limited.retryAfterSeconds);
  const result = await getOrCreateConversation(user.id, await isTestUser(user.id), otherUserId);
  if (!result.ok) {
    return errorPage(request, { titleKey: "pawl.err.conversationTitle", bodyKey: "pawl.err.conversationBody", status: result.status });
  }
  const draft = body.draft === "walk" ? "?draft=walk" : "";
  return seeOther(`/match/conversations/${result.conversationId}${draft}`);
}
