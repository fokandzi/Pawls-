/**
 * Login lockout — HERMETIC.
 *
 * Runs on the in-process PGlite database from src/test-support/pglite-db.ts
 * (built from the real src/db/migrations). No network database, no outbound
 * email, no provider credentials.
 *
 *   node scripts/hermetic-test/run.mjs src/lib/auth/login-lockout.test.ts
 *   bun test src/lib/auth/login-lockout.test.ts
 *
 * What it proves, over the real login handler (not the limiter in isolation):
 *   - a FRESH bucket accepts attempts 1..LOGIN_ATTEMPT_LIMIT and blocks the
 *     next one with 429 + a Retry-After header inside the 15-minute window;
 *   - an earlier attempt already in the same window (here: a successful login,
 *     which is charged before the password is checked) advances the counter, so
 *     the block arrives one submission earlier;
 *   - LOGIN_ATTEMPT_LIMIT is the single source of the number: LIMITS.login, the
 *     rate-limit.ts header comment and the 429 page copy all read it.
 */
import { describe, expect, test, beforeAll, mock } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate, pgSql as q, insertUser } from "../../test-support/pglite-db";

mock.module("../../db", () => ({ sql: () => q }));

type Hash = typeof import("./hash");
type Session = typeof import("./session");
type RL = typeof import("./rate-limit");
type Auth = typeof import("../../auth-handler");

let hash: Hash, session: Session, rl: RL, auth: Auth;
let seq = 0;
const email = (tag: string) => `${tag}-${++seq}@hermetic.example`;

const SITE = "https://pawls.club";
const IP = "203.0.113.7";

function post(fields: Record<string, string>): Request {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request(`${SITE}/auth/login`, {
    method: "POST",
    headers: { Origin: SITE, "x-forwarded-for": IP },
    body,
  });
}

const bucketKey = (addr: string) => `${session.sha256Hex(addr)}|${IP}`;
async function countFor(addr: string): Promise<number> {
  const [row] = await q`SELECT count FROM rate_limits WHERE action = 'login' AND key = ${bucketKey(addr)}`;
  return Number(row?.count ?? 0);
}

beforeAll(async () => {
  await migrate();
  hash = await import("./hash");
  session = await import("./session");
  rl = await import("./rate-limit");
  auth = await import("../../auth-handler");
});

describe("login lockout", () => {
  test("one constant: LIMITS.login, the header comment and the 429 copy", async () => {
    expect(rl.LOGIN_ATTEMPT_LIMIT).toBe(5);
    expect(rl.LIMITS.login).toBe(rl.LOGIN_ATTEMPT_LIMIT);
    const src = readFileSync(join(import.meta.dirname, "rate-limit.ts"), "utf8");
    expect(src).toContain("login:                LOGIN_ATTEMPT_LIMIT / 15 min");
    // No stray literal for the login line in the header comment.
    expect(src).not.toMatch(/login:\s+5 \/ 15 min/);
  });

  test("fresh bucket: 5 attempts accepted, the 6th is 429 with Retry-After", async () => {
    const addr = email("lockout-fresh");
    await insertUser(addr, { verified: true, passwordHash: await hash.hashPassword("correct-horse-9") });

    const statuses: number[] = [];
    for (let i = 0; i < rl.LOGIN_ATTEMPT_LIMIT; i++) {
      statuses.push((await auth.handleAuthPost(post({ email: addr, password: `wrong-guess-${i}` }))).status);
    }
    expect(statuses).toEqual(Array(rl.LOGIN_ATTEMPT_LIMIT).fill(401));
    expect(await countFor(addr)).toBe(rl.LOGIN_ATTEMPT_LIMIT);

    const sixth = await auth.handleAuthPost(post({ email: addr, password: "wrong-guess-6" }));
    expect(sixth.status).toBe(429);
    const retryAfter = Number(sixth.headers.get("Retry-After"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(15 * 60);

    // The counter really reached limit+1, and the page states the same number.
    expect(await countFor(addr)).toBe(rl.LOGIN_ATTEMPT_LIMIT + 1);
    const body = await sixth.text();
    expect(body).toContain("tentatives");
    expect(body).toContain(String(rl.LOGIN_ATTEMPT_LIMIT));
  });

  test("an earlier attempt in the same window blocks one submission earlier", async () => {
    const addr = email("lockout-prior");
    await insertUser(addr, { verified: true, passwordHash: await hash.hashPassword("correct-horse-9") });

    // A successful login spends one attempt: the counter is charged before the
    // password is checked.
    const ok = await auth.handleAuthPost(post({ email: addr, password: "correct-horse-9" }));
    expect(ok.status).toBe(302);
    expect(await countFor(addr)).toBe(1);

    // 1 already spent => only 4 more submissions are accepted in this window.
    const statuses: number[] = [];
    for (let i = 0; i < rl.LOGIN_ATTEMPT_LIMIT - 1; i++) {
      statuses.push((await auth.handleAuthPost(post({ email: addr, password: `wrong-guess-${i}` }))).status);
    }
    expect(statuses).toEqual(Array(rl.LOGIN_ATTEMPT_LIMIT - 1).fill(401));

    const blocked = await auth.handleAuthPost(post({ email: addr, password: "wrong-guess-last" }));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});
