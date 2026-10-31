/**
 * Add a Pawl — HERMETIC end-to-end suite. Requests go through the real native
 * handlers (auth, pawl, match, safety) against in-process PGlite built from the
 * real migrations, including 013. No network, no email provider.
 *
 *   node scripts/hermetic-test/run.mjs src/lib/add-a-pawl.test.ts
 *
 * Email delivery is the one step replaced: with no RESEND key the mailer stays
 * in test mode, so the suite issues the same token sendVerificationFor would
 * mail and posts it to the real /auth/verify-email handler.
 */
import { describe, expect, test, beforeAll, mock } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate, pgSql as q, insertUser } from "../test-support/pglite-db";

mock.module("../db", () => ({ sql: () => q }));

let session: typeof import("./auth/session");
let tokens: typeof import("./auth/email-tokens");
let hash: typeof import("./auth/hash");
let auth: typeof import("../auth-handler");
let pawl: typeof import("../../pawl-api-handler");
let matchApi: typeof import("../../match-api-handler");
let safety: typeof import("../../safety-api-handler");
let deletion: typeof import("./auth/deletion");
let matchCore: typeof import("./match-core");

const SITE = "https://pawls.club";
const COOKIE = "pawls_invite";
let seq = 0;
let ipSeq = 0;
const email = (tag: string) => `${tag}-${++seq}@hermetic.example`;
const nextIp = () => `203.0.113.${(++ipSeq % 250) + 1}`;

function form(path: string, fields: Record<string, string>, cookie = "", ip = nextIp()): Request {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  const headers: Record<string, string> = { Origin: SITE, "x-forwarded-for": ip };
  if (cookie) headers.Cookie = cookie;
  return new Request(`${SITE}${path}`, { method: "POST", headers, body });
}
function jsonPost(path: string, data: unknown, cookie: string): Request {
  const headers: Record<string, string> = { Origin: SITE, "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  return new Request(`${SITE}${path}`, { method: "POST", headers, body: JSON.stringify(data) });
}
const get = (path: string, cookie = "") =>
  new Request(`${SITE}${path}`, { headers: cookie ? { Cookie: cookie } : {} });

async function cookieFor(userId: number): Promise<string> {
  const s = await session.createSession(new Request(`${SITE}/`), userId);
  return s.cookieHeader.split(";")[0];
}
async function dogFor(userId: number, name = "Rex", extra: { hidden?: boolean; demo?: boolean } = {}): Promise<number> {
  const [row] = await q`
    INSERT INTO dog_profiles (user_id, dog_name, breed, age, size, energy_level, location, city, bio, source, is_demo, profile_visibility)
    VALUES (${userId}, ${name}, 'Labrador', 3, 'large', 'high', '12 rue Secrète, Paris', 'Paris', 'bio privée', 'user',
            ${extra.demo ?? false}, ${extra.hidden ? "hidden" : "public"})
    RETURNING id
  `;
  return Number(row.id);
}
/** A verified owner with one public dog and a live invitation. */
async function inviter(name = "Rex") {
  const id = await insertUser(email("inviter"), { verified: true, name: "Secret Owner Name" });
  const dogId = await dogFor(id, name);
  const cookie = await cookieFor(id);
  const res = await pawl.handlePawlRequest(jsonPost("/api/pawl/invite", { dogId }, cookie));
  expect(res.status).toBe(200);
  const data = await res.json();
  return { id, dogId, cookie, token: String(data.url).split("/pawl/")[1], data };
}
async function member(opts: { verified?: boolean; isTest?: boolean } = {}) {
  const id = await insertUser(email("member"), { verified: opts.verified ?? true, isTest: opts.isTest ?? false });
  return { id, cookie: await cookieFor(id) };
}
const scan = (token: string, cookie = "") => pawl.handlePawlRequest(get(`/pawl/${token}`, cookie));
const confirm = (token: string, cookie: string) => pawl.handlePawlRequest(form(`/pawl/${token}/confirm`, {}, cookie));
async function friendshipCount(a: number, b: number): Promise<number> {
  const [row] = await q`
    SELECT count(*)::int AS c FROM pawl_friendships
    WHERE user_low_id = ${Math.min(a, b)} AND user_high_id = ${Math.max(a, b)} AND state = 'active'
  `;
  return Number(row.c);
}
const inviteCookieFrom = (res: Response) =>
  res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`))?.split(";")[0] ?? "";

beforeAll(async () => {
  await migrate();
  // Production's original dog columns come from the runtime DDL in
  // src/db/schema.ts; migrations alone leave dog_profiles without them.
  await q`ALTER TABLE dog_profiles
    ADD COLUMN IF NOT EXISTS dog_name TEXT,
    ADD COLUMN IF NOT EXISTS breed TEXT,
    ADD COLUMN IF NOT EXISTS age INTEGER,
    ADD COLUMN IF NOT EXISTS size TEXT,
    ADD COLUMN IF NOT EXISTS energy_level TEXT,
    ADD COLUMN IF NOT EXISTS temperament TEXT,
    ADD COLUMN IF NOT EXISTS bio TEXT,
    ADD COLUMN IF NOT EXISTS photo_url TEXT,
    ADD COLUMN IF NOT EXISTS location TEXT,
    ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT false`;
  session = await import("./auth/session");
  tokens = await import("./auth/email-tokens");
  hash = await import("./auth/hash");
  auth = await import("../auth-handler");
  pawl = await import("../../pawl-api-handler");
  matchApi = await import("../../match-api-handler");
  safety = await import("../../safety-api-handler");
  deletion = await import("./auth/deletion");
  matchCore = await import("./match-core");
});

function registerFields(address: string): Record<string, string> {
  return { name: "Camille", email: address, date_of_birth: "1990-01-01", password: "correct-horse-battery" };
}

describe("new user: scan, register, verify, original invitation, confirm", () => {
  test("the whole journey, with verification opened on another device", async () => {
    const host = await inviter("Moka");
    const landing = await scan(host.token);
    expect(landing.status).toBe(200);
    const html = await landing.text();
    expect(html).toContain("Vous avez rencontré Moka !");
    expect(html).toContain("Restez en contact pour votre prochaine balade.");
    const inviteCookie = inviteCookieFrom(landing);
    expect(inviteCookie).toContain(host.token);

    const address = email("newbie");
    const reg = await auth.handleRegisterPost(form("/register", registerFields(address), inviteCookie));
    expect(reg.status).toBe(200);
    const [user] = await q`SELECT id FROM users WHERE email = ${address}`;
    const userId = Number(user.id);
    expect(await friendshipCount(userId, host.id)).toBe(0);

    // The verification link is opened WITHOUT the invitation cookie.
    const raw = await tokens.issueEmailToken(userId, "verify");
    const verified = await auth.handleAuthPost(form("/auth/verify-email", { token: raw }));
    expect(verified.status).toBe(302);
    expect(verified.headers.get("location")).toBe(`/pawl/${host.token}`);
    const sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];

    expect(await friendshipCount(userId, host.id)).toBe(0);
    const ready = await (await scan(host.token, sessionCookie)).text();
    expect(ready).toContain("Ajouter un Pawl");
    expect(await friendshipCount(userId, host.id)).toBe(0);

    const confirmed = await confirm(host.token, sessionCookie);
    expect(confirmed.status).toBe(303);
    expect(confirmed.headers.get("location")).toBe(`/pawl/${host.token}?added=1&first=1`);
    expect(await friendshipCount(userId, host.id)).toBe(1);
    const success = await (await pawl.handlePawlRequest(get(`/pawl/${host.token}?added=1&first=1`, sessionCookie))).text();
    expect(success).toContain("Moka est votre premier Pawl !");
    expect(success).toContain("Envoyer un message");
    expect(success).toContain("Prévoir une autre balade");
    const [row] = await q`SELECT joined_new_account FROM pawl_friendships WHERE user_low_id = ${Math.min(userId, host.id)} AND user_high_id = ${Math.max(userId, host.id)}`;
    expect(row.joined_new_account).toBe(true);
    expect(await q`SELECT 1 FROM pawl_pending_invites WHERE user_id = ${userId}`).toHaveLength(0);
  });

  test("a new user has no dog yet and still confirms; the default path is unchanged without an invitation", async () => {
    const host = await inviter();
    const friend = await member();
    expect(await q`SELECT 1 FROM dog_profiles WHERE user_id = ${friend.id}`).toHaveLength(0);
    expect((await confirm(host.token, friend.cookie)).status).toBe(303);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);

    const plain = await insertUser(email("plain"));
    const raw = await tokens.issueEmailToken(plain, "verify");
    const res = await auth.handleAuthPost(form("/auth/verify-email", { token: raw }));
    expect(res.headers.get("location")).toBe("/match/create?verified=1");
  });

  test("an email-unverified account sees the page but cannot confirm", async () => {
    const host = await inviter();
    const friend = await member({ verified: false });
    const page = await (await scan(host.token, friend.cookie)).text();
    expect(page).toContain("Vérifiez d&#39;abord votre adresse");
    expect(page).not.toContain(`/pawl/${host.token}/confirm`);
    const res = await confirm(host.token, friend.cookie);
    expect(res.status).toBe(303);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
    // ...and the account now carries the invitation to the verification link.
    const raw = await tokens.issueEmailToken(friend.id, "verify");
    const verified = await auth.handleAuthPost(form("/auth/verify-email", { token: raw }));
    expect(verified.headers.get("location")).toBe(`/pawl/${host.token}`);
  });
});

describe("existing user: scan, login if needed, confirm", () => {
  async function existing() {
    const address = email("existing");
    const id = await insertUser(address, { verified: true, passwordHash: await hash.hashPassword("correct-horse-battery") });
    return { id, address };
  }
  const login = (address: string, cookie = "") =>
    auth.handleAuthPost(form("/auth/login", { email: address, password: "correct-horse-battery" }, cookie));

  test("login returns to the invitation, not to a generic page", async () => {
    const host = await inviter();
    const user = await existing();
    const inviteCookie = inviteCookieFrom(await scan(host.token));
    const res = await login(user.address, inviteCookie);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/pawl/${host.token}`);
    const sessionCookie = res.headers.getSetCookie()[0].split(";")[0];
    expect(sessionCookie.startsWith("pawls_session=")).toBe(true);
    expect((await confirm(host.token, sessionCookie)).status).toBe(303);
    expect(await friendshipCount(user.id, host.id)).toBe(1);
    const [row] = await q`SELECT joined_new_account FROM pawl_friendships WHERE user_low_id = ${Math.min(user.id, host.id)} AND user_high_id = ${Math.max(user.id, host.id)}`;
    expect(row.joined_new_account).toBe(false);
  });

  // vercel-entry.ts and dev-api-plugin.ts forward headers with setHeader, so a
  // second Set-Cookie on an auth response would silently replace the session.
  test("login and verification answer with exactly one Set-Cookie: the session", async () => {
    const host = await inviter();
    const user = await existing();
    const inviteCookie = inviteCookieFrom(await scan(host.token));
    const res = await login(user.address, inviteCookie);
    expect(res.headers.getSetCookie()).toHaveLength(1);
    expect(res.headers.getSetCookie()[0].startsWith("pawls_session=")).toBe(true);

    const friend = await member({ verified: false });
    await scan(host.token, friend.cookie);
    const raw = await tokens.issueEmailToken(friend.id, "verify");
    const verified = await auth.handleAuthPost(form("/auth/verify-email", { token: raw }));
    expect(verified.headers.get("location")).toBe(`/pawl/${host.token}`);
    expect(verified.headers.getSetCookie()).toHaveLength(1);
  });

  test("the invitation page clears the cookie once signed in, so it cannot hijack later logins", async () => {
    const host = await inviter();
    const user = await existing();
    const inviteCookie = inviteCookieFrom(await scan(host.token));
    const res = await login(user.address, inviteCookie);
    const sessionCookie = res.headers.getSetCookie()[0].split(";")[0];
    const page = await scan(host.token, `${sessionCookie}; ${inviteCookie}`);
    const cleared = page.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`));
    expect(cleared).toContain("Max-Age=0");
    const later = await login(user.address);
    expect(later.headers.get("location")).toBe("/match");
  });

  test("a wrong password does not lose the invitation", async () => {
    const host = await inviter();
    const user = await existing();
    const inviteCookie = inviteCookieFrom(await scan(host.token));
    const bad = await auth.handleAuthPost(form("/auth/login", { email: user.address, password: "wrong" }, inviteCookie));
    expect(bad.status).toBe(401);
    expect((await login(user.address, inviteCookie)).headers.get("location")).toBe(`/pawl/${host.token}`);
  });
});

describe("no friendship before explicit confirmation", () => {
  test("repeat scans, signed in or not, write nothing", async () => {
    const host = await inviter();
    const friend = await member();
    for (let i = 0; i < 3; i++) {
      await scan(host.token);
      await scan(host.token, friend.cookie);
      await pawl.handlePawlRequest(get(`/pawl/${host.token}?added=1&first=1`, friend.cookie));
    }
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
  });

  test("confirm requires POST, a session and a same-site origin", async () => {
    const host = await inviter();
    const friend = await member();
    const viaGet = await pawl.handlePawlRequest(get(`/pawl/${host.token}/confirm`, friend.cookie));
    expect(viaGet.status).toBe(405);
    const anonymous = await pawl.handlePawlRequest(form(`/pawl/${host.token}/confirm`, {}));
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get("location")).toBe(`/pawl/${host.token}`);
    const crossSite = await pawl.handlePawlRequest(
      new Request(`${SITE}/pawl/${host.token}/confirm`, {
        method: "POST",
        headers: { Origin: "https://evil.example", Cookie: friend.cookie },
      }),
    );
    expect(crossSite.status).toBe(403);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
  });
});

describe("browser form behaviour", () => {
  // Found in a real browser: `Referrer-Policy: no-referrer` makes browsers post
  // forms with `Origin: null`, which the CSRF check refuses, so Add a Pawl failed
  // for everyone while handler tests that set Origin by hand stayed green.
  test("the page policy keeps same-site form POSTs verifiable, and null is refused", async () => {
    const host = await inviter();
    const friend = await member();
    const policy = (await scan(host.token, friend.cookie)).headers.get("referrer-policy");
    expect(policy).not.toBe("no-referrer");
    expect(policy).toBe("same-origin");
    const nullOrigin = await pawl.handlePawlRequest(
      new Request(`${SITE}/pawl/${host.token}/confirm`, { method: "POST", headers: { Origin: "null", Cookie: friend.cookie } }),
    );
    expect(nullOrigin.status).toBe(403);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
  });
});

describe("refused connections", () => {
  test("self-invite shows its own state and creates nothing", async () => {
    const host = await inviter();
    expect(await (await scan(host.token, host.cookie)).text()).toContain("votre propre QR code");
    await confirm(host.token, host.cookie);
    expect(await q`SELECT 1 FROM pawl_friendships WHERE user_low_id = ${host.id} OR user_high_id = ${host.id}`).toHaveLength(0);
  });

  test("the schema itself refuses a self-friendship", async () => {
    const host = await inviter();
    let failed = false;
    await q`INSERT INTO pawl_friendships (user_low_id, user_high_id, inviter_user_id) VALUES (${host.id}, ${host.id}, ${host.id})`.catch(() => {
      failed = true;
    });
    expect(failed).toBe(true);
  });

  test("a block in either direction refuses, with the same neutral answer", async () => {
    for (const blockerIsHost of [true, false]) {
      const host = await inviter();
      const friend = await member();
      const [blocker, blocked] = blockerIsHost ? [host.id, friend.id] : [friend.id, host.id];
      await q`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES (${blocker}, ${blocked})`;
      const page = await scan(host.token, friend.cookie);
      expect(page.status).toBe(404);
      const html = await page.text();
      expect(html).toContain("Invitation indisponible");
      expect(html.toLowerCase()).not.toContain("bloqu");
      await confirm(host.token, friend.cookie);
      expect(await friendshipCount(friend.id, host.id)).toBe(0);
    }
  });

  test("invalid token shapes and unknown tokens answer 404 and leak nothing", async () => {
    const friend = await member();
    for (const token of ["nope", "A".repeat(32), "%3Cscript%3E"]) {
      const res = await scan(token, friend.cookie);
      expect(res.status).toBe(404);
      expect(res.headers.getSetCookie()).toHaveLength(0);
      expect(await res.text()).not.toContain("<script>");
      await confirm(token, friend.cookie);
    }
    expect(await q`SELECT 1 FROM pawl_friendships WHERE user_low_id = ${friend.id} OR user_high_id = ${friend.id}`).toHaveLength(0);
  });

  test("a hidden dog, a suspended owner and a test account are not reachable", async () => {
    const hidden = await inviter();
    await q`UPDATE dog_profiles SET profile_visibility = 'hidden' WHERE id = ${hidden.dogId}`;
    const friend = await member();
    expect((await scan(hidden.token)).status).toBe(404);
    expect((await scan(hidden.token, friend.cookie)).status).toBe(404);
    await confirm(hidden.token, friend.cookie);
    expect(await friendshipCount(friend.id, hidden.id)).toBe(0);

    const suspended = await inviter();
    await q`UPDATE users SET suspended_at = NOW() WHERE id = ${suspended.id}`;
    expect((await scan(suspended.token)).status).toBe(404);

    const host = await inviter();
    const tester = await member({ isTest: true });
    expect((await scan(host.token, tester.cookie)).status).toBe(404);
    await confirm(host.token, tester.cookie);
    expect(await friendshipCount(tester.id, host.id)).toBe(0);
  });

  test("invitations are refused for hidden, demo and unverified sources", async () => {
    const owner = await member();
    const hiddenDog = await dogFor(owner.id, "Hidden", { hidden: true });
    const demoDog = await dogFor(owner.id, "Demo", { demo: true });
    expect((await pawl.handlePawlRequest(jsonPost("/api/pawl/invite", { dogId: hiddenDog }, owner.cookie))).status).toBe(409);
    expect((await pawl.handlePawlRequest(jsonPost("/api/pawl/invite", { dogId: demoDog }, owner.cookie))).status).toBe(404);
    const unverified = await member({ verified: false });
    const dog = await dogFor(unverified.id);
    expect((await pawl.handlePawlRequest(jsonPost("/api/pawl/invite", { dogId: dog }, unverified.cookie))).status).toBe(403);
  });
});

describe("revocation and rotation", () => {
  test("a revoked link stops working and shows no dog data", async () => {
    const host = await inviter("Moka");
    const friend = await member();
    expect((await pawl.handlePawlRequest(jsonPost("/api/pawl/invite/revoke", { dogId: host.dogId }, host.cookie))).status).toBe(200);
    const page = await scan(host.token, friend.cookie);
    expect(page.status).toBe(410);
    expect(await page.text()).not.toContain("Moka");
    await confirm(host.token, friend.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
  });

  test("rotation kills the old token and the new one works", async () => {
    const host = await inviter();
    const friend = await member();
    const res = await pawl.handlePawlRequest(jsonPost("/api/pawl/invite/rotate", { dogId: host.dogId }, host.cookie));
    const fresh = String((await res.json()).url).split("/pawl/")[1];
    expect(fresh).not.toBe(host.token);
    expect((await scan(host.token)).status).toBe(410);
    expect((await confirm(fresh, friend.cookie)).status).toBe(303);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
  });

  test("the same live QR is returned on every display, even when raced", async () => {
    const host = await inviter();
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => pawl.handlePawlRequest(jsonPost("/api/pawl/invite", { dogId: host.dogId }, host.cookie))),
    );
    const urls = new Set(await Promise.all(results.map(async (r) => (await r.json()).url)));
    expect(urls.size).toBe(1);
    expect(await q`SELECT 1 FROM pawl_invites WHERE dog_id = ${host.dogId} AND revoked_at IS NULL`).toHaveLength(1);
  });

  test("concurrent rotations leave one live code and no error", async () => {
    const host = await inviter();
    const results = await Promise.all([1, 2, 3].map(() => pawl.handlePawlRequest(jsonPost("/api/pawl/invite/rotate", { dogId: host.dogId }, host.cookie))));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await q`SELECT 1 FROM pawl_invites WHERE dog_id = ${host.dogId} AND revoked_at IS NULL`).toHaveLength(1);
  });

  test("HEAD writes nothing and counts no scan", async () => {
    const host = await inviter();
    const friend = await member({ verified: false });
    await pawl.handlePawlRequest(new Request(`${SITE}/pawl/${host.token}`, { method: "HEAD", headers: { Cookie: friend.cookie } }));
    expect(await q`SELECT 1 FROM pawl_pending_invites WHERE user_id = ${friend.id}`).toHaveLength(0);
  });

  test("the service worker leaves private responses alone", () => {
    const sw = readFileSync(join(import.meta.dirname, "..", "..", "public", "sw.js"), "utf8");
    expect(sw).toContain("url.pathname.startsWith('/api/') || url.pathname.startsWith('/pawl/')) return;");
  });

  test("tokens are 192 random bits, unique and unpredictable", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const host = await inviter();
      expect(host.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
      seen.add(host.token);
    }
    expect(seen.size).toBe(5);
  });
});

describe("duplicates and concurrency", () => {
  test("repeat confirmations keep one friendship and show the already-connected state", async () => {
    const host = await inviter("Moka");
    const friend = await member();
    await confirm(host.token, friend.cookie);
    const again = await confirm(host.token, friend.cookie);
    expect(again.headers.get("location")).toBe(`/pawl/${host.token}`);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
    expect(await (await scan(host.token, friend.cookie)).text()).toContain("déjà connecté à Moka");
  });

  test("ten concurrent confirmations create one friendship", async () => {
    const host = await inviter();
    const friend = await member();
    const results = await Promise.all(Array.from({ length: 10 }, () => confirm(host.token, friend.cookie)));
    expect(results.every((r) => r.status === 303)).toBe(true);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
  });

  test("two owners confirming each other at once create one friendship", async () => {
    const a = await inviter();
    const b = await inviter();
    await Promise.all([confirm(a.token, b.cookie), confirm(b.token, a.cookie)]);
    expect(await friendshipCount(a.id, b.id)).toBe(1);
  });
});

describe("authorization", () => {
  test("another owner's invitations cannot be read, rotated or revoked", async () => {
    const host = await inviter();
    const attacker = await member();
    for (const path of ["/api/pawl/invite", "/api/pawl/invite/rotate", "/api/pawl/invite/revoke"]) {
      const res = await pawl.handlePawlRequest(jsonPost(path, { dogId: host.dogId }, attacker.cookie));
      expect(res.status).toBe(404);
    }
    expect((await scan(host.token)).status).toBe(200);
  });

  test("unauthenticated API calls are refused", async () => {
    const host = await inviter();
    for (const [path, body] of [
      ["/api/pawl/invite", { dogId: host.dogId }],
      ["/api/pawl/invite/rotate", { dogId: host.dogId }],
      ["/api/pawl/invite/revoke", { dogId: host.dogId }],
      ["/api/pawl/friends/remove", { friendshipId: 1 }],
      ["/api/pawl/conversation", { otherUserId: host.id }],
    ] as const) {
      expect((await pawl.handlePawlRequest(jsonPost(path, body, ""))).status).toBe(401);
    }
    expect((await pawl.handlePawlRequest(get("/api/pawl/friends"))).status).toBe(401);
  });

  test("another pair's friendship cannot be seen or removed", async () => {
    const host = await inviter();
    const friend = await member();
    await confirm(host.token, friend.cookie);
    const stranger = await member();
    const list = await (await pawl.handlePawlRequest(get("/api/pawl/friends", stranger.cookie))).json();
    expect(list.friends).toHaveLength(0);
    const [row] = await q`SELECT id FROM pawl_friendships WHERE inviter_user_id = ${host.id}`;
    const res = await pawl.handlePawlRequest(jsonPost("/api/pawl/friends/remove", { friendshipId: row.id }, stranger.cookie));
    expect(res.status).toBe(404);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
  });
});

describe("public invitation data", () => {
  test("exposes name, breed and photo only", async () => {
    const host = await inviter("Moka");
    const [owner] = await q`SELECT email FROM users WHERE id = ${host.id}`;
    const res = await scan(host.token);
    const html = await res.text();
    expect(html).toContain("Moka");
    expect(html).toContain("Labrador");
    for (const secret of [String(owner.email), "Secret Owner Name", "12 rue Secrète", "bio privée", "Paris"]) {
      expect(html).not.toContain(secret);
    }
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(html).toContain('name="robots" content="noindex"');
  });

  test("the invitation API returns no owner data, and dog names are escaped", async () => {
    const host = await inviter("<img src=x onerror=alert(1)>");
    expect(Object.keys(host.data).sort()).toEqual(["dogName", "ok", "qrSvg", "url"]);
    expect(await (await scan(host.token)).text()).not.toContain("<img src=x");
  });

  test("the QR is generated for the invitation URL", async () => {
    const host = await inviter();
    expect(host.data.url).toBe(`${SITE}/pawl/${host.token}`);
    expect(host.data.qrSvg.startsWith("<svg")).toBe(true);
  });
});

describe("no open redirect", () => {
  test("the post-authentication path is never taken from the request", async () => {
    const host = await inviter();
    const friend = await member();
    const address = email("redir");
    await insertUser(address, { verified: true, passwordHash: await hash.hashPassword("correct-horse-battery") });
    for (const value of ["https://evil.example/x", "//evil.example", "/\\evil.example", "../../login"]) {
      const res = await auth.handleAuthPost(
        form("/auth/login?next=https://evil.example", { email: address, password: "correct-horse-battery", next: value }, `${COOKIE}=${encodeURIComponent(value)}`),
      );
      expect(res.headers.get("location")).toBe("/match");
    }
    const page = await pawl.handlePawlRequest(get(`/pawl/${host.token}?next=https://evil.example`, friend.cookie));
    expect(await page.text()).not.toContain("evil.example");
  });
});

describe("friendship and messaging", () => {
  async function friends() {
    const host = await inviter();
    const friend = await member();
    await confirm(host.token, friend.cookie);
    return { host, friend };
  }
  const start = (cookie: string, otherUserId: number, draft?: string) =>
    pawl.handlePawlRequest(form("/api/pawl/conversation", { otherUserId: String(otherUserId), ...(draft ? { draft } : {}) }, cookie));
  const conversationIdFrom = (res: Response) => Number(res.headers.get("location")!.match(/conversations\/(\d+)/)![1]);
  const send = (cookie: string, id: number, body: string) =>
    matchApi.handleMatchApi(jsonPost(`/api/match/conversations/${id}/messages`, { body }, cookie));
  const friendsOf = async (cookie: string) => (await (await pawl.handlePawlRequest(get("/api/pawl/friends", cookie))).json()).friends;
  const remove = (cookie: string, friendshipId: number) =>
    pawl.handlePawlRequest(jsonPost("/api/pawl/friends/remove", { friendshipId }, cookie));

  test("a friendship is separate from matches, and writes no swipe", async () => {
    const { host } = await friends();
    expect(await q`SELECT 1 FROM matches WHERE profile_id_1 = ${host.dogId} OR profile_id_2 = ${host.dogId}`).toHaveLength(0);
    expect(await q`SELECT 1 FROM swipes WHERE swiper_profile_id = ${host.dogId} OR target_profile_id = ${host.dogId}`).toHaveLength(0);
  });

  test("friends can message and plan a walk through the existing conversation", async () => {
    const { host, friend } = await friends();
    const opened = await start(friend.cookie, host.id, "walk");
    expect(opened.status).toBe(303);
    expect(opened.headers.get("location")).toMatch(/^\/match\/conversations\/\d+\?draft=walk$/);
    const id = conversationIdFrom(opened);
    expect((await send(friend.cookie, id, "Salut !")).status).toBe(200);
    const view = await (await matchApi.handleMatchApi(get(`/api/match/conversations/${id}`, host.cookie))).json();
    expect(view.messages).toHaveLength(1);
    const list = await (await matchApi.handleMatchApi(get("/api/match/conversations", host.cookie))).json();
    expect(list.conversations.map((c: any) => c.id)).toContain(id);
    expect(conversationIdFrom(await start(host.cookie, friend.id))).toBe(id);
  });

  test("an unknown draft name is dropped", async () => {
    const { host, friend } = await friends();
    const res = await start(friend.cookie, host.id, "javascript:alert(1)");
    expect(res.headers.get("location")).toMatch(/^\/match\/conversations\/\d+$/);
  });

  test("strangers still cannot message: a QR scan alone opens nothing", async () => {
    const host = await inviter();
    const stranger = await member();
    await scan(host.token, stranger.cookie);
    expect((await start(stranger.cookie, host.id)).status).toBe(404);
  });

  test("a block closes an existing friendship conversation and hides the friend", async () => {
    const { host, friend } = await friends();
    const id = conversationIdFrom(await start(friend.cookie, host.id));
    const blocked = await safety.handleSafetyApi(jsonPost("/api/safety/block", { userId: host.id }, friend.cookie));
    expect(blocked.status).toBe(200);
    expect((await send(host.cookie, id, "encore moi")).status).toBe(404);
    expect((await send(friend.cookie, id, "non")).status).toBe(404);
    expect((await start(host.cookie, friend.id)).status).toBe(404);
    expect(await friendsOf(host.cookie)).toHaveLength(0);
  });

  test("removing a friendship closes messaging", async () => {
    const { host, friend } = await friends();
    const id = conversationIdFrom(await start(friend.cookie, host.id));
    const [row] = await friendsOf(friend.cookie);
    expect((await remove(friend.cookie, row.friendship_id)).status).toBe(200);
    expect((await send(host.cookie, id, "hello")).status).toBe(404);
    expect(await friendsOf(host.cookie)).toHaveLength(0);
  });

  test("someone the inviter removed cannot walk back in through the old QR", async () => {
    const { host, friend } = await friends();
    const [row] = await friendsOf(host.cookie);
    await remove(host.cookie, row.friendship_id);
    expect((await scan(host.token, friend.cookie)).status).toBe(404);
    await confirm(host.token, friend.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
    // A new QR is the inviter's own decision to be reachable again.
    const res = await pawl.handlePawlRequest(jsonPost("/api/pawl/invite/rotate", { dogId: host.dogId }, host.cookie));
    const fresh = String((await res.json()).url).split("/pawl/")[1];
    await confirm(fresh, friend.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
  });

  test("someone who removed the friendship themselves can come back", async () => {
    const { host, friend } = await friends();
    const [row] = await friendsOf(friend.cookie);
    await remove(friend.cookie, row.friendship_id);
    await confirm(host.token, friend.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
  });
});

describe("block, unblock and removal", () => {
  async function pair() {
    const host = await inviter();
    const friend = await member();
    await confirm(host.token, friend.cookie);
    const opened = await pawl.handlePawlRequest(form("/api/pawl/conversation", { otherUserId: String(host.id) }, friend.cookie));
    const conversationId = Number(opened.headers.get("location")!.match(/conversations\/(\d+)/)![1]);
    return { host, friend, conversationId };
  }
  const safetyPost = (path: string, userId: number, cookie: string) =>
    safety.handleSafetyApi(jsonPost(path, { userId }, cookie));
  const send = (cookie: string, id: number) =>
    matchApi.handleMatchApi(jsonPost(`/api/match/conversations/${id}/messages`, { body: "coucou" }, cookie));
  const view = (cookie: string, id: number) => matchApi.handleMatchApi(get(`/api/match/conversations/${id}`, cookie));
  const open = (cookie: string, otherUserId: number) =>
    pawl.handlePawlRequest(form("/api/pawl/conversation", { otherUserId: String(otherUserId) }, cookie));
  const friendsOf = async (cookie: string) => (await (await pawl.handlePawlRequest(get("/api/pawl/friends", cookie))).json());
  const rotated = async (host: { dogId: number; cookie: string }) => {
    const res = await pawl.handlePawlRequest(jsonPost("/api/pawl/invite/rotate", { dogId: host.dogId }, host.cookie));
    return String((await res.json()).url).split("/pawl/")[1];
  };

  test("a block ends contact at once, in both directions, on every surface", async () => {
    const { host, friend, conversationId } = await pair();
    await safetyPost("/api/safety/block", friend.id, host.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
    for (const cookie of [host.cookie, friend.cookie]) {
      expect((await send(cookie, conversationId)).status).toBe(404);
      expect((await view(cookie, conversationId)).status).toBe(404);
      expect((await friendsOf(cookie)).friends).toHaveLength(0);
      const list = await (await matchApi.handleMatchApi(get("/api/match/conversations", cookie))).json();
      expect(list.conversations).toHaveLength(0);
    }
    expect((await open(friend.cookie, host.id)).status).toBe(404);
  });

  test("unblocking restores neither the friendship nor messaging", async () => {
    const { host, friend, conversationId } = await pair();
    await safetyPost("/api/safety/block", friend.id, host.cookie);
    expect((await safetyPost("/api/safety/unblock", friend.id, host.cookie)).status).toBe(200);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
    expect((await friendsOf(friend.cookie)).friends).toHaveLength(0);
    expect((await send(friend.cookie, conversationId)).status).toBe(404);
    expect((await send(host.cookie, conversationId)).status).toBe(404);
    expect((await open(host.cookie, friend.id)).status).toBe(404);
  });

  test("after unblocking, the blocked person cannot use the blocker's old QR; a new one needs a fresh confirmation", async () => {
    const { host, friend } = await pair();
    await safetyPost("/api/safety/block", friend.id, host.cookie);
    await safetyPost("/api/safety/unblock", friend.id, host.cookie);
    expect((await scan(host.token, friend.cookie)).status).toBe(404);
    await confirm(host.token, friend.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
    const fresh = await rotated(host);
    expect(await (await scan(fresh, friend.cookie)).text()).toContain("Ajouter un Pawl");
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
    await confirm(fresh, friend.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
  });

  test("the blocker may reconnect themselves, explicitly, after unblocking", async () => {
    const { host, friend } = await pair();
    await safetyPost("/api/safety/block", host.id, friend.cookie);
    await safetyPost("/api/safety/unblock", host.id, friend.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
    await confirm(host.token, friend.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
  });

  test("a moderator block ends the friendship and survives its removal", async () => {
    const { host, friend } = await pair();
    const safetyCore = await import("./safety-core");
    const admin = await insertUser(email("admin"), { verified: true });
    const report = await safetyCore.createReport(friend.id, false, { targetType: "user", targetId: host.id, category: "harassment", details: "" });
    expect((await safetyCore.adminActOnReport(admin, report.reportId!, "block_user", null)).ok).toBe(true);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
    await q`DELETE FROM blocks WHERE blocker_user_id = ${friend.id}`;
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
  });

  test("a confirmation that slipped past a block is swept before unblocking", async () => {
    const { host, friend } = await pair();
    await q`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES (${host.id}, ${friend.id})`;
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
    await safetyPost("/api/safety/unblock", friend.id, host.cookie);
    expect(await friendshipCount(friend.id, host.id)).toBe(0);
  });

  test("an active match keeps its own messaging after a friendship is removed", async () => {
    const { host, friend, conversationId } = await pair();
    const dog = await dogFor(friend.id, "Matched");
    await matchCore.recordSwipe(friend.id, false, host.dogId, "like");
    await matchCore.recordSwipe(host.id, false, dog, "like");
    const { friends: [row] } = await friendsOf(host.cookie);
    await pawl.handlePawlRequest(jsonPost("/api/pawl/friends/remove", { friendshipId: row.friendship_id }, host.cookie));
    expect((await send(friend.cookie, conversationId)).status).toBe(200);
  });

  test("/friends lists a blocked former friend so the block can be undone, for the blocker only", async () => {
    const { host, friend } = await pair();
    await safetyPost("/api/safety/block", friend.id, host.cookie);
    expect((await friendsOf(host.cookie)).blocked.map((b: any) => b.other_user_id)).toEqual([friend.id]);
    expect((await friendsOf(friend.cookie)).blocked).toHaveLength(0);
  });

  test("a dog hidden after the friendship disappears for a friend, in the list and the thread", async () => {
    const { host, friend, conversationId } = await pair();
    await q`UPDATE dog_profiles SET profile_visibility = 'hidden' WHERE id = ${host.dogId}`;
    const thread = await (await view(friend.cookie, conversationId)).json();
    expect(thread.conversation.dog_name).toBe(null);
    expect(thread.conversation.photo_url).toBe(null);
    expect(thread.conversation.owner_name).toBeTruthy();
    const list = await (await matchApi.handleMatchApi(get("/api/match/conversations", friend.cookie))).json();
    expect(list.conversations[0].dog_name).toBe(null);
    expect((await friendsOf(friend.cookie)).friends[0].dog_name).toBe(null);
  });

  test("a hidden dog also stops showing on the invitation page for an existing friend", async () => {
    const { host, friend } = await pair();
    await q`UPDATE dog_profiles SET profile_visibility = 'hidden' WHERE id = ${host.dogId}`;
    const res = await scan(host.token, friend.cookie);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("Labrador");
  });

  test("the blocked list falls back to the owner's name for a hidden dog", async () => {
    const { host, friend } = await pair();
    await q`UPDATE dog_profiles SET profile_visibility = 'hidden' WHERE id = ${host.dogId}`;
    await safetyPost("/api/safety/block", host.id, friend.cookie);
    expect((await friendsOf(friend.cookie)).blocked[0].name).toBe("Secret Owner Name");
  });

  test("a friend gets no location; a match still does", async () => {
    const { host, friend, conversationId } = await pair();
    const asFriend = await (await view(friend.cookie, conversationId)).json();
    expect(asFriend.conversation.dog_name).toBeTruthy();
    expect(asFriend.conversation.location).toBe(null);
    expect(asFriend.conversation.city).toBe(null);
    const list = await (await matchApi.handleMatchApi(get("/api/match/conversations", friend.cookie))).json();
    expect(JSON.stringify(list)).not.toContain("Secrète");
    expect(list.conversations[0].city).toBe(null);
    const dog = await dogFor(friend.id, "Matched");
    await matchCore.recordSwipe(friend.id, false, host.dogId, "like");
    await matchCore.recordSwipe(host.id, false, dog, "like");
    const asMatch = await (await view(friend.cookie, conversationId)).json();
    expect(asMatch.conversation.city).toBe("Paris");
  });
});

describe("existing unverified accounts", () => {
  /** Real mailer code path, with only the Resend HTTP call answered locally. */
  async function withMail<T>(run: (inbox: string[]) => Promise<T>): Promise<T> {
    const inbox: string[] = [];
    const realFetch = globalThis.fetch;
    process.env.RESEND_API_KEY = "hermetic-not-a-key";
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      inbox.push(String(JSON.parse(String(init.body)).text));
      return new Response(JSON.stringify({ id: "hermetic" }));
    }) as any;
    try {
      return await run(inbox);
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.RESEND_API_KEY;
    }
  }
  const tokenIn = (mail: string) => decodeURIComponent(mail.match(/verify-email\?token=([^\s]+)/)![1]);
  async function legacyUser() {
    const address = email("legacy");
    const id = await insertUser(address, { passwordHash: await hash.hashPassword("correct-horse-battery") });
    return { id, address };
  }
  const login = (address: string, cookie = "") =>
    auth.handleAuthPost(form("/auth/login", { email: address, password: "correct-horse-battery" }, cookie));
  const request = (address: string) => auth.handleAuthPost(form("/auth/verification-request", { email: address }));
  const verifiedAt = async (id: number) => (await q`SELECT email_verified_at FROM users WHERE id = ${id}`)[0].email_verified_at;

  test("login is refused with no session, and the page offers a new link", async () => {
    await withMail(async () => {
      const user = await legacyUser();
      const res = await login(user.address);
      expect(res.status).toBe(403);
      expect(res.headers.getSetCookie()).toHaveLength(0);
      const html = await res.text();
      expect(html).toContain('action="/auth/verification-request"');
      expect(html).toContain(user.address);
      expect(await verifiedAt(user.id)).toBe(null);
    });
  });

  test("locked out, request a link, verify, signed in: verification is the only thing that changes the account", async () => {
    await withMail(async (inbox) => {
      const user = await legacyUser();
      await login(user.address);
      expect((await request(user.address)).status).toBe(200);
      expect(inbox).toHaveLength(1);
      expect(await verifiedAt(user.id)).toBe(null);
      expect((await login(user.address)).status).toBe(403);
      const res = await auth.handleAuthPost(form("/auth/verify-email", { token: tokenIn(inbox[0]) }));
      expect(res.status).toBe(302);
      expect(await verifiedAt(user.id)).toBeTruthy();
      expect((await login(user.address)).status).toBe(302);
    });
  });

  test("an expired link offers recovery and a new link works", async () => {
    await withMail(async (inbox) => {
      const user = await legacyUser();
      const raw = await tokens.issueEmailToken(user.id, "verify");
      await q`UPDATE email_tokens SET expires_at = NOW() - interval '1 minute' WHERE user_id = ${user.id}`;
      const res = await auth.handleAuthPost(form("/auth/verify-email", { token: raw }));
      expect(res.status).toBe(404);
      expect(await res.text()).toContain('action="/auth/verification-request"');
      expect(await verifiedAt(user.id)).toBe(null);
      await request(user.address);
      await auth.handleAuthPost(form("/auth/verify-email", { token: tokenIn(inbox[0]) }));
      expect(await verifiedAt(user.id)).toBeTruthy();
    });
  });

  test("the answer is identical for unknown, verified and unverified addresses, and only one gets mail", async () => {
    await withMail(async (inbox) => {
      const unverified = (await legacyUser()).address;
      const verified = email("verified");
      await insertUser(verified, { verified: true });
      const suspended = email("suspended");
      await insertUser(suspended);
      await q`UPDATE users SET suspended_at = NOW() WHERE email = ${suspended}`;
      const unknown = email("unknown");
      const pages: string[] = [];
      for (const address of [unverified, verified, suspended, unknown]) {
        const res = await request(address);
        expect(res.status).toBe(200);
        pages.push((await res.text()).replaceAll(address, "ADDRESS"));
      }
      expect(new Set(pages).size).toBe(1);
      expect(inbox).toHaveLength(1);
    });
  });

  test("requests are capped per address, and need a same-site origin", async () => {
    await withMail(async (inbox) => {
      const user = await legacyUser();
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await request(user.address)).status);
      expect(statuses).toEqual([200, 200, 200, 429]);
      expect(inbox).toHaveLength(3);
      const body = new FormData();
      body.set("email", user.address);
      const crossSite = await auth.handleAuthPost(
        new Request(`${SITE}/auth/verification-request`, { method: "POST", headers: { Origin: "https://evil.example" }, body }),
      );
      expect(crossSite.status).toBe(403);
    });
  });

  test("without mail delivery the page says nothing was sent, and login stays allowed as inherited", async () => {
    const user = await legacyUser();
    const res = await request(user.address);
    expect(await res.text()).toContain("Aucun e-mail envoyé");
    expect((await login(user.address)).status).toBe(302);
    expect(await verifiedAt(user.id)).toBe(null);
  });

  test("a blocked login keeps the invitation through a new link on another device", async () => {
    await withMail(async (inbox) => {
      const host = await inviter();
      const user = await legacyUser();
      const inviteCookie = inviteCookieFrom(await scan(host.token));
      expect((await login(user.address, inviteCookie)).status).toBe(403);
      await request(user.address);
      const res = await auth.handleAuthPost(form("/auth/verify-email", { token: tokenIn(inbox[0]) }));
      expect(res.headers.get("location")).toBe(`/pawl/${host.token}`);
    });
  });
});

describe("before migration 013 is applied", () => {
  const TABLES = ["pawl_pending_invites", "pawl_friendships", "pawl_invites"];
  async function withoutFeatureTables(run: () => Promise<void>) {
    const logged: unknown[][] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    for (const t of TABLES) await q.query(`ALTER TABLE ${t} RENAME TO hidden_${t}`);
    try {
      await run();
      expect(logged.filter((args) => String(args[0]).includes("[pawl]"))).toHaveLength(0);
    } finally {
      console.error = realError;
      for (const t of TABLES) await q.query(`ALTER TABLE hidden_${t} RENAME TO ${t}`);
    }
  }

  test("matches, messaging, block and login all keep working", async () => {
    const a = await member();
    const b = await member();
    const dogA = await dogFor(a.id, "A");
    const dogB = await dogFor(b.id, "B");
    await matchCore.recordSwipe(a.id, false, dogB, "like");
    await matchCore.recordSwipe(b.id, false, dogA, "like");
    const address = email("premigration");
    await insertUser(address, { verified: true, passwordHash: await hash.hashPassword("correct-horse-battery") });
    await withoutFeatureTables(async () => {
      const started = await matchApi.handleMatchApi(jsonPost("/api/match/conversations/start", { otherUserId: b.id }, a.cookie));
      expect(started.status).toBe(200);
      const { conversationId } = await started.json();
      const sent = await matchApi.handleMatchApi(jsonPost(`/api/match/conversations/${conversationId}/messages`, { body: "ok" }, a.cookie));
      expect(sent.status).toBe(200);
      const list = await matchApi.handleMatchApi(get("/api/match/conversations", b.cookie));
      expect(list.status).toBe(200);
      expect((await list.json()).conversations).toHaveLength(1);
      expect((await matchApi.handleMatchApi(get(`/api/match/conversations/${conversationId}`, b.cookie))).status).toBe(200);
      const login = await auth.handleAuthPost(form("/auth/login", { email: address, password: "correct-horse-battery" }, `${COOKIE}=${"A".repeat(32)}`));
      expect(login.headers.get("location")).toBe("/match");
      const reg = await auth.handleRegisterPost(form("/register", registerFields(email("prereg")), `${COOKIE}=${"A".repeat(32)}`));
      expect(reg.status).toBe(200);
      // No match to short-circuit on: the friendship lookup itself must degrade.
      const stranger = await member();
      const refused = await matchApi.handleMatchApi(jsonPost("/api/match/conversations/start", { otherUserId: stranger.id }, a.cookie));
      expect(refused.status).toBe(404);
      expect((await safety.handleSafetyApi(jsonPost("/api/safety/block", { userId: b.id }, a.cookie))).status).toBe(200);
      expect((await safety.handleSafetyApi(jsonPost("/api/safety/unblock", { userId: b.id }, a.cookie))).status).toBe(200);
    });
  });

  test("the feature itself answers a controlled 503", async () => {
    const owner = await member();
    const dog = await dogFor(owner.id);
    const realError = console.error;
    console.error = () => {};
    for (const t of TABLES) await q.query(`ALTER TABLE ${t} RENAME TO hidden_${t}`);
    try {
      expect((await pawl.handlePawlRequest(jsonPost("/api/pawl/invite", { dogId: dog }, owner.cookie))).status).toBe(503);
      expect((await pawl.handlePawlRequest(get(`/pawl/${"A".repeat(32)}`))).status).toBe(503);
    } finally {
      console.error = realError;
      for (const t of TABLES) await q.query(`ALTER TABLE hidden_${t} RENAME TO ${t}`);
    }
  });

  test("a database error other than a missing table still surfaces", async () => {
    const { isMissingTable } = await import("./pawl-relationship");
    expect(isMissingTable({ code: "42P01" })).toBe(true);
    expect(isMissingTable({ code: "57P01" })).toBe(false);
    expect(isMissingTable(new Error("relation does not exist"))).toBe(false);
  });
});

describe("funnel analytics", () => {
  test("scan, signup, friendship and first message fire once, with no token or identifier", async () => {
    const captured: string[] = [];
    const realFetch = globalThis.fetch;
    process.env.POSTHOG_API_KEY = "phc_hermetic";
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      captured.push(String(init.body));
      return new Response("{}");
    }) as any;
    try {
      const host = await inviter();
      const inviteCookie = inviteCookieFrom(await scan(host.token));
      const address = email("funnel");
      await auth.handleRegisterPost(form("/register", registerFields(address), inviteCookie));
      const [user] = await q`SELECT id FROM users WHERE email = ${address}`;
      const raw = await tokens.issueEmailToken(Number(user.id), "verify");
      const verified = await auth.handleAuthPost(form("/auth/verify-email", { token: raw }));
      const sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];
      await confirm(host.token, sessionCookie);
      const opened = await pawl.handlePawlRequest(form("/api/pawl/conversation", { otherUserId: String(host.id) }, sessionCookie));
      const id = Number(opened.headers.get("location")!.match(/conversations\/(\d+)/)![1]);
      await matchApi.handleMatchApi(jsonPost(`/api/match/conversations/${id}/messages`, { body: "un" }, sessionCookie));
      await matchApi.handleMatchApi(jsonPost(`/api/match/conversations/${id}/messages`, { body: "deux" }, host.cookie));

      const events = captured.map((b) => JSON.parse(b));
      const byName = (name: string) => events.filter((e) => e.event === name);
      expect(byName("pawl_scan")).toHaveLength(1);
      expect(byName("pawl_scan")[0].properties.user_type).toBe("anonymous");
      expect(byName("pawl_signup")).toHaveLength(1);
      expect(byName("pawl_friendship_confirmed")[0].properties.user_type).toBe("new");
      expect(byName("pawl_first_message")).toHaveLength(1);
      expect(byName("pawl_first_message")[0].properties.user_type).toBe("new");
      for (const body of captured) {
        expect(body).not.toContain(host.token);
        expect(body).not.toContain(address);
        expect(body).not.toContain("/pawl/");
      }
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.POSTHOG_API_KEY;
    }
  });
});

describe("cleanup and existing flows", () => {
  test("deleting a dog removes its invitation and keeps the friendship", async () => {
    const host = await inviter();
    const friend = await member();
    await confirm(host.token, friend.cookie);
    expect((await matchCore.deleteDog(host.id, host.dogId)).ok).toBe(true);
    expect((await scan(host.token)).status).toBe(404);
    expect(await friendshipCount(friend.id, host.id)).toBe(1);
  });

  test("account deletion leaves no invitation, friendship or pending row", async () => {
    const host = await inviter();
    const friend = await member();
    await confirm(host.token, friend.cookie);
    const [row] = await q`SELECT id, email, name, role, preferred_language, country, city, timezone FROM users WHERE id = ${host.id}`;
    const result = await deletion.deleteUserAccount({
      id: host.id, email: row.email, name: row.name, role: row.role, emailVerified: true,
      preferredLanguage: row.preferred_language, country: row.country, city: row.city, timezone: row.timezone,
    });
    expect(result.ok).toBe(true);
    expect(await q`SELECT 1 FROM pawl_invites WHERE owner_user_id = ${host.id}`).toHaveLength(0);
    expect(await q`SELECT 1 FROM pawl_friendships WHERE inviter_user_id = ${host.id}`).toHaveLength(0);
    expect((await scan(host.token)).status).toBe(404);
  });

  test("swipe still creates a match, and matched users still message", async () => {
    const a = await member();
    const b = await member();
    const dogA = await dogFor(a.id, "A");
    const dogB = await dogFor(b.id, "B");
    await matchCore.recordSwipe(a.id, false, dogB, "like");
    const second = await matchCore.recordSwipe(b.id, false, dogA, "like");
    expect((second as any).matchCreated).toBe(true);
    const started = await matchApi.handleMatchApi(jsonPost("/api/match/conversations/start", { otherUserId: b.id }, a.cookie));
    const { conversationId } = await started.json();
    const sent = await matchApi.handleMatchApi(jsonPost(`/api/match/conversations/${conversationId}/messages`, { body: "hello" }, a.cookie));
    expect(sent.status).toBe(200);
    expect(await q`SELECT 1 FROM pawl_friendships WHERE user_low_id = ${Math.min(a.id, b.id)} AND user_high_id = ${Math.max(a.id, b.id)}`).toHaveLength(0);
  });

  test("registration without an invitation binds nothing", async () => {
    const address = email("plainreg");
    const res = await auth.handleRegisterPost(form("/register", registerFields(address)));
    expect(res.status).toBe(200);
    const [user] = await q`SELECT id FROM users WHERE email = ${address}`;
    expect(await q`SELECT 1 FROM pawl_pending_invites WHERE user_id = ${user.id}`).toHaveLength(0);
  });

  test("all three runtimes route the feature", () => {
    const root = join(import.meta.dirname, "..", "..");
    for (const file of ["serve.ts", "vercel-entry.ts", "dev-api-plugin.ts"]) {
      const text = readFileSync(join(root, file), "utf8");
      expect(text).toContain("isPawlPath(");
      expect(text).toContain("handlePawlRequest(");
    }
  });
});
