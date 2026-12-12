/**
 * Minimal health endpoint — "failure visibility, no false success".
 *
 * Contract (deliberately tiny):
 *   GET /health → 200 {"status":"ok"}        when the database answers
 *               → 503 {"status":"degraded"}  when it does not
 *
 * Nothing else is returned: no env values, no token fragments, no counts, no
 * user data, no commit ids, no hostnames, no feature flags. A truthful 503 is
 * the whole point — a 200 while the database is down would be exactly the kind
 * of lie this endpoint exists to remove.
 *
 * Anonymous access is intended (uptime probes have no session) and the answer
 * is never cached.
 */
import { sql } from "../db";

const NO_STORE = "no-store, max-age=0, must-revalidate";

export interface HealthSnapshot {
  status: "ok" | "degraded";
}

/** Probe the database. Never throws, never leaks the reason it failed. */
export async function healthSnapshot(): Promise<HealthSnapshot> {
  try {
    await sql()`SELECT 1`;
    return { status: "ok" };
  } catch (err) {
    console.error("[health] database probe failed", err);
    return { status: "degraded" };
  }
}

/** Native /health handler — wired pre-SSR in serve.ts and vercel-entry.ts. */
export async function handleHealthRequest(request: Request): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": NO_STORE,
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }), {
      status: 405,
      headers: { ...headers, Allow: "GET, HEAD" },
    });
  }
  const snapshot = await healthSnapshot();
  return new Response(JSON.stringify(snapshot), {
    status: snapshot.status === "ok" ? 200 : 503,
    headers,
  });
}
