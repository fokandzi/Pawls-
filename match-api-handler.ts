/**
 * Real Match — native HTTP API (pre-SSR, wired in serve.ts AND vercel-entry.ts,
 * same proven pattern as auth-handler.ts). All state-changing Match endpoints
 * run here so identity always comes from the session cookie, never the client.
 *
 * Endpoints:
 *   GET  /api/match/mine        -> { user: {id, email, lang, isTest}, dogs: [...] }
 *   GET  /api/match/discovery   -> { dogs: [...], count }
 *   GET  /api/match/matches     -> { matches: [...] }
 *   POST /api/match/swipe       -> { ok, matchCreated, matchId, duplicate, error? }
 *   POST /api/match/dog/edit    -> { ok, error? }   (JSON or form-encoded)
 *   POST /api/match/dog/photo   -> multipart upload/replace/remove of the dog
 *                                  photo (photo_url); 401 unauth, 403 non-owner
 *   POST /api/match/dog/delete  -> { ok, error? }   (JSON or form-encoded)
 *   POST /api/match/lang        -> { ok, error? }   (JSON or form-encoded)
 *
 * POSTs require a same-site Origin/Referer (CSRF). GETs are safe (no state
 * change). Every response is controlled JSON; DB failures degrade to an honest
 * 503 { error } — never an uncontrolled 500 page.
 */
import { getSessionUser } from "./src/lib/auth/session";
import { assertSameOrigin } from "./src/lib/auth/csrf";
import { rateLimit } from "./src/lib/auth/rate-limit";
import { sql } from "./src/db";
import {
  discoveryCandidates,
  matchesForUser,
  recordSwipe,
  editDog,
  deleteDog,
  setUserLanguage,
  getMyDogs,
} from "./src/lib/match-core";
import {
  getOrCreateConversation,
  conversationsForUser,
  conversationView,
  sendMessage,
  markConversationRead,
  isConversationParticipant,
} from "./src/lib/message-core";
import { handleDogPhotoRequest } from "./src/lib/dog-photo-route";
import { langFor, validationMessage } from "./src/lib/i18n/validation";
import type { Lang } from "./src/lib/i18n";

const NO_STORE = "no-store, max-age=0, must-revalidate";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": NO_STORE },
  });
}

function badJson(message: string, status = 400): Response {
  return json({ ok: false, error: message }, status);
}

/**
 * Validation failure on submitted input, rendered FRENCH-FIRST.
 *
 * `error` is a stable machine code (dictionary key) for clients to branch on;
 * `message` is the dictionary copy in the signed-in user's language (FR by
 * default) — that is the string the Match UI displays, so a French user never
 * gets an English sentence back from a form. Before 2026-12-13 these were
 * hard-coded English sentences naming the missing field.
 */
function badInput(key: string, lang: Lang, status = 400): Response {
  return json({ ok: false, error: key, message: validationMessage(key, lang) }, status);
}

function rateLimited(retryAfterSeconds: number): Response {
  // Batch F1: the 429 body carries FR-first copy (like booking-api-handler's
  // coreError) so no client has to invent the message, and the FR UI never
  // falls back to an English sentence.
  const res = json(
    {
      ok: false,
      error: "RATE_LIMITED",
      message: "Too many requests — please try again later.",
      messageFr: "Trop de demandes en peu de temps — réessayez dans un instant.",
    },
    429,
  );
  res.headers.set("Retry-After", String(retryAfterSeconds));
  return res;
}

/** Read a JSON or form-encoded body into a plain object. */
async function readBody(request: Request): Promise<Record<string, unknown>> {
  const ct = (request.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("application/json")) {
    try {
      const parsed = await request.json();
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  try {
    const form = await request.formData();
    const out: Record<string, unknown> = {};
    for (const key of form.keys()) {
      const val = form.get(key);
      out[key] = val instanceof File ? String(val.name) : val;
    }
    return out;
  } catch {
    return {};
  }
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export async function handleMatchApi(request: Request): Promise<Response> {
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return badJson("bad request", 400);
  }

  const sessionUser = await getSessionUser(request).catch(() => null);
  const authed = !!sessionUser;
  // Language for every validation message this request can render back.
  const lang: Lang = langFor(sessionUser?.preferredLanguage);

  switch (pathname) {
    case "/api/match/mine": {
      if (!sessionUser) return json({ user: null, dogs: [] });
      const dogs = await getMyDogs(sessionUser.id).catch(() => []);
      // `is_test` is a DB column, not a session field: read it exactly like
      // /api/match/discovery does below, so a test account is never reported as
      // a real one (the old hardcoded `false` was a contract bug — audit §D).
      // The read is non-fatal: if it fails the response keeps `isTest: false`,
      // which is the safe (non-promotional) default.
      const isTest = await (async () => {
        try {
          const [row] = await sql()`SELECT is_test FROM users WHERE id = ${sessionUser.id}`;
          return !!((row as any)?.is_test);
        } catch {
          return false;
        }
      })();
      return json({
        user: {
          id: sessionUser.id,
          email: sessionUser.email,
          lang: sessionUser.preferredLanguage === "en" ? "en" : "fr",
          isTest,
          // Drives the persistent, truthful "email non vérifiée" banner in the
          // Match UI (P0 login-gate companion). Server-derived only.
          emailVerified: sessionUser.emailVerified,
        },
        dogs,
      });
    }

    case "/api/match/discovery": {
      if (!sessionUser) return json({ error: "UNAUTHENTICATED", message: validationMessage("auth.err.loginRequired", lang) }, 401);
      try {
        const [isTestRows] = await sql()`SELECT is_test FROM users WHERE id = ${sessionUser.id}`;
        const isTest = !!((isTestRows as any)?.is_test);
        const dogs = await discoveryCandidates(sessionUser.id, isTest);
        return json({ dogs, count: dogs.length });
      } catch (err) {
        console.error("[match-api] discovery failed", err);
        return json({ error: "DB_UNAVAILABLE", message: validationMessage("match.err.discoveryUnavailable", lang) }, 503);
      }
    }

    case "/api/match/matches": {
      if (!sessionUser) return json({ error: "UNAUTHENTICATED", message: validationMessage("auth.err.loginRequired", lang) }, 401);
      try {
        const [isTestRows] = await sql()`SELECT is_test FROM users WHERE id = ${sessionUser.id}`;
        const isTest = !!((isTestRows as any)?.is_test);
        const matches = await matchesForUser(sessionUser.id, isTest);
        return json({ matches });
      } catch (err) {
        console.error("[match-api] matches failed", err);
        return json({ error: "DB_UNAVAILABLE", message: validationMessage("match.err.matchesUnavailable", lang) }, 503);
      }
    }

    case "/api/match/swipe": {
      if (request.method !== "POST") return badJson("POST required", 405);
      const csrf = assertSameOrigin(request);
      if (!csrf.ok) return json({ ok: false, error: csrf.error }, 403);
      if (!sessionUser) return json({ ok: false, error: "UNAUTHENTICATED", message: validationMessage("auth.err.loginRequired", lang) }, 401);
      const body = await readBody(request);
      const targetDogId = num(body.targetDogId ?? body.target);
      const direction = String(body.direction ?? "").trim();
      if (targetDogId === null) return badInput("match.err.targetDogIdRequired", lang);
      try {
        const [isTestRows] = await sql()`SELECT is_test FROM users WHERE id = ${sessionUser.id}`;
        const isTest = !!((isTestRows as any)?.is_test);
        const result = await recordSwipe(sessionUser.id, isTest, targetDogId, direction);
        if (!result.ok) return json(result, result.status);
        return json({ ok: true, matchCreated: result.matchCreated, matchId: result.matchId, duplicate: result.duplicate });
      } catch (err) {
        console.error("[match-api] swipe failed", err);
        return json({ ok: false, error: "DB_UNAVAILABLE", message: validationMessage("match.err.swipeUnavailable", lang) }, 503);
      }
    }

    // ── Dog photo (P0 batch B): multipart upload / replace / remove ──────
    // Real file storage for dog_profiles.photo_url. Same pre-SSR path as the
    // rest of the Match API; the endpoint does its own CSRF, session and
    // ownership checks (see src/lib/dog-photo-route.ts). Deliberately NOT
    // routed through readBody() below — that helper strips File parts, and the
    // photo IS the payload here.
    case "/api/match/dog/photo": {
      return handleDogPhotoRequest(request, sessionUser);
    }

    case "/api/match/dog/edit": {
      if (request.method !== "POST") return badJson("POST required", 405);
      const csrf = assertSameOrigin(request);
      if (!csrf.ok) return json({ ok: false, error: csrf.error }, 403);
      if (!sessionUser) return json({ ok: false, error: "UNAUTHENTICATED", message: validationMessage("auth.err.loginRequired", lang) }, 401);
      const body = await readBody(request);
      const dogId = num(body.dogId);
      if (dogId === null) return badInput("match.err.dogIdRequired", lang);
      try {
        const result = await editDog(sessionUser.id, dogId, body);
        if (!result.ok) return json({ ok: false, error: result.error }, result.status);
        const next = String(body.next ?? "").trim();
        if (next && next.startsWith("/")) return new Response(null, { status: 302, headers: { Location: next, "Cache-Control": NO_STORE } });
        return json({ ok: true });
      } catch (err) {
        console.error("[match-api] dog edit failed", err);
        return json({ ok: false, error: "DB_UNAVAILABLE", message: validationMessage("match.err.saveUnavailable", lang) }, 503);
      }
    }

    case "/api/match/dog/delete": {
      if (request.method !== "POST") return badJson("POST required", 405);
      const csrf = assertSameOrigin(request);
      if (!csrf.ok) return json({ ok: false, error: csrf.error }, 403);
      if (!sessionUser) return json({ ok: false, error: "UNAUTHENTICATED", message: validationMessage("auth.err.loginRequired", lang) }, 401);
      const body = await readBody(request);
      const dogId = num(body.dogId);
      if (dogId === null) return badInput("match.err.dogIdRequired", lang);
      if (String(body.confirm ?? "") !== "1") return badInput("match.err.confirmRequired", lang);
      try {
        const result = await deleteDog(sessionUser.id, dogId);
        if (!result.ok) return json({ ok: false, error: result.error }, result.status);
        const next = String(body.next ?? "").trim();
        if (next && next.startsWith("/")) return new Response(null, { status: 302, headers: { Location: next, "Cache-Control": NO_STORE } });
        return json({ ok: true });
      } catch (err) {
        console.error("[match-api] dog delete failed", err);
        return json({ ok: false, error: "DB_UNAVAILABLE", message: validationMessage("match.err.deleteUnavailable", lang) }, 503);
      }
    }

    case "/api/match/lang": {
      if (request.method !== "POST") return badJson("POST required", 405);
      const csrf = assertSameOrigin(request);
      if (!csrf.ok) return json({ ok: false, error: csrf.error }, 403);
      if (!sessionUser) return json({ ok: false, error: "UNAUTHENTICATED", message: validationMessage("auth.err.loginRequired", lang) }, 401);
      const body = await readBody(request);
      const requestedLang = String(body.lang ?? "").trim();
      try {
        const ok = await setUserLanguage(sessionUser.id, requestedLang);
        if (!ok) return badInput("match.err.langInvalid", lang);
        const next = String(body.next ?? "").trim();
        if (next && (next.startsWith("/") || next.startsWith("http://localhost:3000") || next.startsWith("https://pawls.club"))) {
          const target = next.startsWith("http") ? new URL(next).pathname + new URL(next).search : next;
          return new Response(null, { status: 302, headers: { Location: target, "Cache-Control": NO_STORE } });
        }
        return json({ ok: true, lang: requestedLang });
      } catch (err) {
        console.error("[match-api] lang failed", err);
        return json({ ok: false, error: "DB_UNAVAILABLE" }, 503);
      }
    }

    // ── Messaging: conversation list (GET only; never mutates) ───────────
    case "/api/match/conversations": {
      if (request.method !== "GET") return badJson("GET required", 405);
      if (!sessionUser) return json({ error: "UNAUTHENTICATED", message: validationMessage("auth.err.loginRequired", lang) }, 401);
      try {
        const [isTestRows] = await sql()`SELECT is_test FROM users WHERE id = ${sessionUser.id}`;
        const isTest = !!((isTestRows as any)?.is_test);
        const conversations = await conversationsForUser(sessionUser.id, isTest);
        return json({ conversations });
      } catch (err) {
        console.error("[match-api] conversations failed", err);
        return json({ error: "DB_UNAVAILABLE", message: validationMessage("match.err.conversationsUnavailable", lang) }, 503);
      }
    }

    // ── Messaging: start (get-or-create) a conversation with a matched user ──
    case "/api/match/conversations/start": {
      if (request.method !== "POST") return badJson("POST required", 405);
      const csrf = assertSameOrigin(request);
      if (!csrf.ok) return json({ ok: false, error: csrf.error }, 403);
      if (!sessionUser) return json({ ok: false, error: "UNAUTHENTICATED", message: validationMessage("auth.err.loginRequired", lang) }, 401);
      const startLimit = await rateLimit("conversation-start", `u${sessionUser.id}`);
      if (startLimit.limited) return rateLimited(startLimit.retryAfterSeconds);
      const body = await readBody(request);
      const otherUserId = num(body.otherUserId ?? body.userId);
      if (otherUserId === null) return badInput("match.err.otherUserIdRequired", lang);
      try {
        const [isTestRows] = await sql()`SELECT is_test FROM users WHERE id = ${sessionUser.id}`;
        const isTest = !!((isTestRows as any)?.is_test);
        const result = await getOrCreateConversation(sessionUser.id, isTest, otherUserId);
        if (!result.ok) return json(result, result.status);
        return json({ ok: true, conversationId: result.conversationId });
      } catch (err) {
        console.error("[match-api] conversation start failed", err);
        return json({ ok: false, error: "DB_UNAVAILABLE", message: validationMessage("match.err.conversationStartUnavailable", lang) }, 503);
      }
    }

    default: {
      // ── Messaging: conversation view / send / mark-read (id-based) ──────
      const convMatch = pathname.match(/^\/api\/match\/conversations\/(\d+)$/);
      const msgMatch = pathname.match(/^\/api\/match\/conversations\/(\d+)\/messages$/);
      const readMatch = pathname.match(/^\/api\/match\/conversations\/(\d+)\/read$/);
      const conversationId = (convMatch ?? msgMatch ?? readMatch)?.[1]
        ? Number((convMatch ?? msgMatch ?? readMatch)![1])
        : null;

      if (conversationId === null) return badJson("Not found", 404);
      if (!sessionUser) return json({ error: "UNAUTHENTICATED", message: validationMessage("auth.err.loginRequired", lang) }, 401);

      try {
        const [isTestRows] = await sql()`SELECT is_test FROM users WHERE id = ${sessionUser.id}`;
        const isTest = !!((isTestRows as any)?.is_test);
        void isTest; // membership gates below are user-level (test parity is enforced at creation)

        if (convMatch && request.method === "GET") {
          const view = await conversationView(sessionUser.id, conversationId);
          if (!view) return json({ error: "NOT_FOUND", message: validationMessage("match.err.conversationNotFound", lang) }, 404);
          return json(view);
        }

        if (msgMatch && request.method === "POST") {
          const csrf = assertSameOrigin(request);
          if (!csrf.ok) return json({ ok: false, error: csrf.error }, 403);
          // QUOTA POLICY (batch F1): the send budget is charged ONLY for a
          // conversation the caller can actually see. Until now rateLimit() ran
          // first and the membership/not-found gate lived inside sendMessage(),
          // so every request answered "not found" still consumed one send — a
          // caller could burn a user's bucket with 404s, and the stored counter
          // stopped meaning "messages this user was allowed to send".
          // Abuse tradeoff: the precheck is ONE indexed SELECT on
          // conversation_participants, taken after the session and CSRF checks,
          // so a 404 flood costs exactly what a GET on the same path already
          // costs — no new unbounded work per request, and the limiter still
          // refuses the (limit+1)th authorised send for the rest of the window.
          if (!(await isConversationParticipant(conversationId, sessionUser.id))) {
            return json({ error: "NOT_FOUND", message: validationMessage("match.err.conversationNotFound", lang) }, 404);
          }
          const sendLimit = await rateLimit("message-send", `u${sessionUser.id}`);
          if (sendLimit.limited) return rateLimited(sendLimit.retryAfterSeconds);
          const body = await readBody(request);
          const result = await sendMessage(sessionUser.id, conversationId, body.body, body.senderProfileId);
          if (!result.ok) return json({ ok: false, error: result.error }, result.status);
          return json({ ok: true, message: result.message });
        }

        if (readMatch && request.method === "POST") {
          const csrf = assertSameOrigin(request);
          if (!csrf.ok) return json({ ok: false, error: csrf.error }, 403);
          const result = await markConversationRead(sessionUser.id, conversationId);
          if (!result.ok) return json({ ok: false, error: result.error }, result.status);
          return json({ ok: true, readCount: result.readCount });
        }

        return badJson("Method not allowed", 405);
      } catch (err) {
        console.error("[match-api] conversation request failed", err);
        return json({ error: "DB_UNAVAILABLE", message: validationMessage("match.err.requestUnavailable", lang) }, 503);
      }
    }
  }
}

/** Convenience: current user + isTest, or null. Used by SSR pages that need it. */
export async function matchSessionInfo(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return null;
  try {
    const [row] = await sql()`SELECT is_test FROM users WHERE id = ${user.id}`;
    return { id: user.id, lang: user.preferredLanguage === "en" ? "en" : "fr", isTest: !!((row as any)?.is_test) };
  } catch {
    return { id: user.id, lang: user.preferredLanguage === "en" ? "en" : "fr", isTest: false };
  }
}
