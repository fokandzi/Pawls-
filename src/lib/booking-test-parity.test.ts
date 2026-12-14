/**
 * Booking — test parity for provider eligibility (E2E run 14/12, flow 9).
 *
 * Root cause of « 403 PROVIDER_NOT_BOOKABLE » for an approved provider: the
 * harness provider is owned by a TEST account (is_test=true) and the clause
 * required `u.is_test = false` for every viewer, so the booking journey could
 * never be proven with isolated test accounts. Rule now (same as match-core):
 *   - real / anonymous viewer → real-owned providers only (unchanged public rule);
 *   - test viewer            → test-owned providers only.
 * Hermetic: PGlite in-process, no network.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate, pg, insertUser } from "../test-support/pglite-db";
import { getBookableProvider, isTestUser } from "./booking-core";

async function insertProvider(ownerId: number | null, opts: { status?: string; demo?: boolean } = {}): Promise<number> {
  const r = await pg.query<{ id: number }>(
    `INSERT INTO providers (name, category, description, location, owner_user_id, approval_status, is_demo)
     VALUES ('P', 'walker', 'd', 'Paris', $1, $2, $3) RETURNING id`,
    [ownerId, opts.status ?? "approved", opts.demo ?? false],
  );
  return Number(r.rows[0].id);
}

describe("getBookableProvider — test parity", () => {
  test("real viewer: real provider bookable, test provider not", async () => {
    await migrate();
    const realOwner = await insertUser(`real-owner-${Date.now()}@pawls-e2e.test`, { verified: true, isTest: false });
    const testOwner = await insertUser(`test-owner-${Date.now()}@pawls-e2e.test`, { verified: true, isTest: true });
    const realP = await insertProvider(realOwner);
    const testP = await insertProvider(testOwner);
    expect((await getBookableProvider(realP))?.id).toBe(realP);
    expect(await getBookableProvider(testP)).toBeNull();
    expect((await getBookableProvider(realP, false))?.id).toBe(realP);
    expect(await getBookableProvider(testP, false)).toBeNull();
  });

  test("test viewer: test provider bookable, real provider not", async () => {
    await migrate();
    const realOwner = await insertUser(`real-owner2-${Date.now()}@pawls-e2e.test`, { verified: true, isTest: false });
    const testOwner = await insertUser(`test-owner2-${Date.now()}@pawls-e2e.test`, { verified: true, isTest: true });
    const realP = await insertProvider(realOwner);
    const testP = await insertProvider(testOwner);
    expect((await getBookableProvider(testP, true))?.id).toBe(testP);
    expect(await getBookableProvider(realP, true)).toBeNull();
  });

  test("the other clauses still hold for both viewers", async () => {
    await migrate();
    const testOwner = await insertUser(`test-owner3-${Date.now()}@pawls-e2e.test`, { verified: true, isTest: true });
    const pending = await insertProvider(testOwner, { status: "pending" });
    const demo = await insertProvider(testOwner, { demo: true });
    const unowned = await insertProvider(null);
    for (const viewerIsTest of [false, true]) {
      expect(await getBookableProvider(pending, viewerIsTest)).toBeNull();
      expect(await getBookableProvider(demo, viewerIsTest)).toBeNull();
      expect(await getBookableProvider(unowned, viewerIsTest)).toBeNull();
    }
  });

  test("isTestUser reads the column; unknown or missing ids fall back to the public rule", async () => {
    await migrate();
    const t = await insertUser(`t-${Date.now()}@pawls-e2e.test`, { isTest: true });
    const r = await insertUser(`r-${Date.now()}@pawls-e2e.test`, { isTest: false });
    expect(await isTestUser(t)).toBe(true);
    expect(await isTestUser(r)).toBe(false);
    expect(await isTestUser(null)).toBe(false);
    expect(await isTestUser(undefined)).toBe(false);
    expect(await isTestUser(999999)).toBe(false);
  });
});

describe("wiring — every booking entry point applies the viewer's parity", () => {
  const root = join(import.meta.dirname, "..", "..");
  const read = (p: string) => readFileSync(join(root, p), "utf8");

  test("createBookingForActor passes the actor's test flag", () => {
    expect(read("src/lib/booking-core.ts")).toContain("getBookableProvider(providerId, await isTestUser(actor.userId))");
  });

  test("availability GET uses the session viewer and answers 403 in French too", () => {
    const h = read("booking-api-handler.ts");
    expect(h).toContain("getBookableProvider(providerId, await isTestUser(viewer?.id))");
    expect(h).toContain(`messageFr: "Ce prestataire n'est pas disponible à la réservation."`);
  });

  test("provider detail page no longer hard-codes is_test = false", () => {
    const page = read("src/routes/book.$providerId.tsx");
    expect(page).toContain("u.is_test = ${viewerIsTest}");
    expect(page).not.toContain("AND u.is_test = false`");
  });
});
