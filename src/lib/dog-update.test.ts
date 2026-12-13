/**
 * Regression: a dog NAME edit must persist (E2E 2026-12-12, flow 5).
 *
 * The observed defect: editing a dog profile changed `bio` but not the name —
 * the create form posts `dogName`, the edit planner only looked for `dog_name`,
 * so the name was silently dropped while the request still answered {ok:true}.
 *
 * This suite runs the statement `editDog` executes against an in-process PGlite
 * database built from the real migrations, so it proves the stored row really
 * changes. Hermetic: no DATABASE_URL, no network.
 */
import { describe, expect, test } from "bun:test";
import { migrate, pg, insertUser } from "../test-support/pglite-db";
import { planDogUpdate } from "./dog-update";

async function seedDog(userId: number, name: string): Promise<number> {
  const r = await pg.query<{ id: number }>(
    `INSERT INTO dog_profiles (owner_name, dog_name, breed, age, size, energy_level,
       temperament, bio, location, user_id)
     VALUES ('Owner',$1,'Beagle',3,'medium','medium','calm','old bio','Paris',$2)
     RETURNING id`,
    [name, userId],
  );
  return Number(r.rows[0].id);
}

const nameOf = async (id: number): Promise<string> => {
  const r = await pg.query<{ dog_name: string }>(`SELECT dog_name FROM dog_profiles WHERE id = $1`, [id]);
  return String(r.rows[0].dog_name);
};

describe("dog name edit persists", () => {
  test("camelCase dogName (the create-form spelling) updates the stored name", async () => {
    await migrate();
    const uid = await insertUser("dogname-camel+test@pawls-e2e.test", { verified: true, isTest: true });
    const dogId = await seedDog(uid, "Pixel");
    expect(await nameOf(dogId)).toBe("Pixel");

    const plan = planDogUpdate({ dogName: "Rex", bio: "nouvelle bio" }, dogId, uid);
    expect(plan.ok).toBe(true);
    expect(plan.sql).not.toBeNull();
    await pg.query(plan.sql as string, plan.params as any[]);

    // The E2E defect: the name stayed "Pixel". It must now be "Rex", and the
    // bio (which always worked) must still be written by the same statement.
    expect(await nameOf(dogId)).toBe("Rex");
    const row = await pg.query<{ bio: string }>(`SELECT bio FROM dog_profiles WHERE id = $1`, [dogId]);
    expect(String(row.rows[0].bio)).toBe("nouvelle bio");
  });

  test("snake_case dog_name (the edit-form spelling) still updates the name", async () => {
    await migrate();
    const uid = await insertUser("dogname-snake+test@pawls-e2e.test", { verified: true, isTest: true });
    const dogId = await seedDog(uid, "Pixel");

    const plan = planDogUpdate({ dog_name: "Nala" }, dogId, uid);
    expect(plan.ok).toBe(true);
    await pg.query(plan.sql as string, plan.params as any[]);
    expect(await nameOf(dogId)).toBe("Nala");
  });

  test("an explicitly cleared name is refused, never silently ignored", async () => {
    await migrate();
    const uid = await insertUser("dogname-empty+test@pawls-e2e.test", { verified: true, isTest: true });
    const dogId = await seedDog(uid, "Pixel");

    const plan = planDogUpdate({ dogName: "   " }, dogId, uid);
    expect(plan.ok).toBe(false);
    expect(plan.status).toBe(400);
    expect(plan.sql).toBeNull();
    expect(await nameOf(dogId)).toBe("Pixel");
  });

  test("the statement stays scoped to the owner (a foreign user_id cannot rename it)", async () => {
    await migrate();
    const owner = await insertUser("dogname-owner+test@pawls-e2e.test", { verified: true, isTest: true });
    const other = await insertUser("dogname-other+test@pawls-e2e.test", { verified: true, isTest: true });
    const dogId = await seedDog(owner, "Pixel");

    const plan = planDogUpdate({ dogName: "Stolen" }, dogId, other);
    expect(plan.ok).toBe(true);
    await pg.query(plan.sql as string, plan.params as any[]);
    expect(await nameOf(dogId)).toBe("Pixel");
  });
});
