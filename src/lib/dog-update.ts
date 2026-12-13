/**
 * Dog profile update planning — the pure half of `editDog` (src/lib/match-core.ts).
 *
 * WHY THIS IS ITS OWN MODULE
 * `editDog` lives in a module that imports the database. The SQL it builds is
 * exactly what made the 2026-12-12 E2E fail (flow 5): the create form posts
 * `dogName`, the edit planner only looked for `dog_name`, so a name edit was
 * SILENTLY dropped — `{ok:true}` came back and the row kept the old name, while
 * `bio` (same spelling in both forms) persisted. Keeping the planner pure and
 * database-free lets the regression test run the produced statement against an
 * in-process PGlite database and prove the new name is actually stored.
 *
 * Both spellings are accepted for every field (the create form is camelCase,
 * the edit form is snake_case), so neither client can be silently ignored.
 * An explicitly cleared REQUIRED name is refused instead of being ignored.
 */

const SIZES = new Set(["small", "medium", "large"]);
const ENERGY = new Set(["low", "medium", "high"]);
const SEXES = new Set(["male", "female"]);

export interface DogUpdatePlan {
  ok: boolean;
  status: number;
  error?: string;
  /** Complete UPDATE statement (including the ownership guard), or null when
   *  the submission carried no change at all. */
  sql: string | null;
  params: unknown[];
}

function cleanStr(v: unknown, max: number): string | null {
  if (v === null || v === undefined || v === "") return null;
  return String(v).trim().slice(0, max) || null;
}

/** First key present in the body wins — camelCase and snake_case both work. */
function pick(fields: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(fields, key)) return fields[key];
  }
  return undefined;
}

/**
 * Plan the UPDATE for a dog the session user owns.
 *
 * Ownership is still enforced in SQL (`WHERE id = $n AND user_id = $n+1`) — the
 * planner never widens what a request may touch.
 */
export function planDogUpdate(
  fields: Record<string, unknown>,
  dogId: number,
  sessionUserId: number,
): DogUpdatePlan {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const add = (col: string, val: unknown) => {
    sets.push(`${col} = $${sets.length + 1}`);
    vals.push(val);
  };

  // Dog name — REQUIRED. A cleared name is refused, never silently ignored.
  const nameRaw = pick(fields, "dog_name", "dogName");
  if (nameRaw !== undefined) {
    const name = cleanStr(nameRaw, 120);
    if (name === null) return { ok: false, status: 400, error: "dog_name is required", sql: null, params: [] };
    add("dog_name", name);
  }

  const breed = cleanStr(pick(fields, "breed"), 120);
  if (breed !== null) add("breed", breed);
  const temperament = cleanStr(pick(fields, "temperament"), 300);
  if (temperament !== null) add("temperament", temperament);
  const bio = cleanStr(pick(fields, "bio"), 1000);
  if (bio !== null) add("bio", bio);
  const vaccination = cleanStr(pick(fields, "vaccination_status", "vaccinationStatus"), 60);
  if (vaccination !== null) add("vaccination_status", vaccination);

  const sex = cleanStr(pick(fields, "sex"), 20);
  if (sex !== null) {
    if (!SEXES.has(sex)) {
      return { ok: false, status: 400, error: "sex must be 'male', 'female' or empty", sql: null, params: [] };
    }
    add("sex", sex);
  } else {
    add("sex", null);
  }

  const energy = cleanStr(pick(fields, "energy_level", "energyLevel"), 20);
  if (energy !== null) {
    if (!ENERGY.has(energy)) {
      return { ok: false, status: 400, error: "energy_level must be low/medium/high", sql: null, params: [] };
    }
    add("energy_level", energy);
  }

  const dob = cleanStr(pick(fields, "date_of_birth", "dateOfBirth"), 10);
  if (dob !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      return { ok: false, status: 400, error: "date_of_birth must be YYYY-MM-DD", sql: null, params: [] };
    }
    const d = new Date(dob + "T00:00:00Z");
    if (Number.isNaN(d.getTime()) || d.getTime() > Date.now()) {
      return { ok: false, status: 400, error: "date_of_birth is invalid or in the future", sql: null, params: [] };
    }
    add("date_of_birth", dob);
  } else {
    add("date_of_birth", null);
  }

  const weightRaw = pick(fields, "weight_kg", "weightKg");
  if (weightRaw !== undefined && weightRaw !== null && weightRaw !== "") {
    const w = Number(weightRaw);
    if (!Number.isFinite(w) || w < 0.5 || w > 150) {
      return { ok: false, status: 400, error: "weight_kg must be between 0.5 and 150", sql: null, params: [] };
    }
    add("weight_kg", w);
  } else {
    add("weight_kg", null);
  }

  const booleans: Array<[string, string]> = [
    ["dog_friendly", "dogFriendly"],
    ["child_friendly", "childFriendly"],
    ["neutered_spayed", "neuteredSpayed"],
  ];
  for (const [col, alias] of booleans) {
    const v = pick(fields, col, alias);
    if (v === "true" || v === true) add(col, true);
    else if (v === "false" || v === false) add(col, false);
    else if (v === "" || v === null || v === undefined) add(col, null);
    else return { ok: false, status: 400, error: `${col} must be true/false`, sql: null, params: [] };
  }

  const vis = cleanStr(pick(fields, "profile_visibility", "profileVisibility"), 20);
  if (vis !== null) {
    if (vis !== "public" && vis !== "hidden") {
      return { ok: false, status: 400, error: "profile_visibility must be 'public' or 'hidden'", sql: null, params: [] };
    }
    add("profile_visibility", vis);
  }

  if (sets.length === 0) return { ok: true, status: 200, sql: null, params: [] };

  const params = [...vals, dogId, sessionUserId];
  const sql = `UPDATE dog_profiles SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $${params.length - 1} AND user_id = $${params.length}`;
  return { ok: true, status: 200, sql, params };
}
