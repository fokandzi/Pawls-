/**
 * Regression: a database built from src/db/migrations alone must accept the
 * exact INSERT that POST /match/create runs (dog-profile-handler.ts).
 *
 * 001 creates dog_profiles as a one-column stub, which made the full CREATE in
 * 002 a no-op; 015 adds the columns back with ADD COLUMN IF NOT EXISTS.
 * Hermetic: PGlite in-process, no network.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate, pg, insertUser } from "../test-support/pglite-db";

const HANDLER_COLUMNS = [
  "owner_name", "dog_name", "breed", "age", "size", "energy_level", "temperament",
  "bio", "photo_url", "location", "email", "instagram", "tiktok", "twitter", "youtube", "user_id",
];

describe("dog_profiles on a fresh, migrations-only database", () => {
  test("every column the create handler writes exists", async () => {
    await migrate();
    const r = await pg.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'dog_profiles'`,
    );
    const have = new Set(r.rows.map((x) => x.column_name));
    for (const c of HANDLER_COLUMNS) expect(have.has(c)).toBe(true);
  });

  test("the handler's INSERT succeeds and the visibility/source defaults apply", async () => {
    await migrate();
    const uid = await insertUser("fresh-db+test@pawls-e2e.test", { verified: true, isTest: true });
    const r = await pg.query<{ id: number; profile_visibility: string; source: string }>(
      `INSERT INTO dog_profiles (owner_name, dog_name, breed, age, size, energy_level, temperament,
         bio, photo_url, location, email, instagram, tiktok, twitter, youtube, user_id)
       VALUES ('O','D','Beagle',3,'medium','high','calm',null,null,'Paris',null,null,null,null,null,$1)
       RETURNING id, profile_visibility, source`,
      [uid],
    );
    expect(r.rows[0].id).toBeGreaterThan(0);
    expect(r.rows[0].profile_visibility).toBe("public");
    expect(r.rows[0].source).toBe("user");
  });

  test("015 is additive only (safe and idempotent on production)", () => {
    const sqlText = readFileSync(
      join(import.meta.dirname, "..", "db", "migrations", "015_dog_profiles_fresh_db_columns.sql"), "utf8",
    ).split("\n").filter((l) => l.trim() && !l.trim().startsWith("--"));
    expect(sqlText.length).toBeGreaterThan(30);
    for (const l of sqlText) expect(l).toMatch(/^ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS [a-z_]+ /);
  });
});
