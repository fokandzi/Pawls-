/**
 * Regression: every user-facing validation message is FRENCH-FIRST through the
 * i18n dictionary (E2E 2026-12-12, flow 5 saw English
 * "Please complete the required fields: …" on a French-first product).
 *
 * One test per corrected message. Each one asserts three things:
 *   1. the FR copy exists, is French, and is not the old English sentence;
 *   2. the EN counterpart exists and differs (a real translation, not a copy);
 *   3. the handler that renders it actually references the key — so the copy
 *      cannot drift back to a hard-coded English string.
 *
 * Hermetic: reads source files and the dictionaries only, no DB, no network.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { t } from ".";
import { langFor, validationMessage, validationMessageFor } from "./validation";

const root = join(import.meta.dirname, "..", "..", "..");
/**
 * Source with comments removed: the assertions are about CODE, and the file
 * headers legitimately quote the old English sentences when explaining why the
 * copy moved into the dictionary.
 */
const read = (rel: string) =>
  readFileSync(join(root, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
    .join("\n");

/**
 * French copy is recognisable by its accents or French function words (several
 * of these messages — "Identifiant du chien ciblé manquant." — carry no accent).
 */
const FRENCH_WORDS =
  /\b(merci|vous|votre|la|le|les|du|de|des|une|pour|identifiant|connectez|choisir|impossible|doit)\b/i;
const looksFrench = (s: string) => /[àâäéèêëîïôöùûüçœ]/i.test(s) || FRENCH_WORDS.test(s);

interface Case {
  key: string;
  file: string;
  /** The hard-coded English string this key replaced, when there was one. */
  replaced?: string;
}

const CASES: Case[] = [
  {
    key: "dogProfile.err.unreadable",
    file: "dog-profile-handler.ts",
    replaced: "Could not read the dog profile form",
  },
  {
    key: "dogProfile.err.missingFields",
    file: "dog-profile-handler.ts",
    replaced: "Please complete the required field",
  },
  {
    key: "dogProfile.err.invalidSize",
    file: "dog-profile-handler.ts",
    replaced: "Please choose a valid size",
  },
  {
    key: "dogProfile.err.invalidEnergy",
    file: "dog-profile-handler.ts",
    replaced: "Please choose a valid energy level",
  },
  { key: "match.err.dogIdRequired", file: "match-api-handler.ts", replaced: "dogId is required" },
  {
    key: "match.err.targetDogIdRequired",
    file: "match-api-handler.ts",
    replaced: "targetDogId is required",
  },
  {
    key: "match.err.confirmRequired",
    file: "match-api-handler.ts",
    replaced: "confirmation required",
  },
  { key: "match.err.langInvalid", file: "match-api-handler.ts", replaced: "lang must be 'fr' or 'en'" },
  {
    key: "match.err.otherUserIdRequired",
    file: "match-api-handler.ts",
    replaced: "otherUserId is required",
  },
  {
    key: "auth.err.loginRequired",
    file: "src/lib/auth/authz.ts",
    replaced: 'message: "Please log in to continue."',
  },
  {
    key: "auth.err.forbidden",
    file: "src/lib/auth/authz.ts",
    replaced: 'message: "You do not have permission to do this."',
  },
];

describe("user-facing validation messages are French-first", () => {
  for (const c of CASES) {
    test(`${c.key} — FR copy, EN counterpart, wired in ${c.file}`, () => {
      const fr = t(c.key, "fr");
      const en = t(c.key, "en");

      // 1. A real FR string: resolved (not the raw key), French, not English copy.
      expect(fr).not.toBe(c.key);
      expect(looksFrench(fr)).toBe(true);

      // 2. EN exists and is genuinely different.
      expect(en).not.toBe(c.key);
      expect(en).not.toBe(fr);
      expect(looksFrench(en)).toBe(false);

      // 3. The handler renders the key (never a hard-coded English sentence).
      const source = read(c.file);
      expect(source).toContain(`"${c.key}"`);
      if (c.replaced) expect(source).not.toContain(c.replaced);
    });
  }

  test("the missing-fields message interpolates the French field labels", () => {
    const msg = validationMessage("dogProfile.err.missingFields", "fr", {
      fields: `${t("create.dogName", "fr")}, ${t("create.breed", "fr")}`,
    });
    expect(msg).toContain("Nom du chien");
    expect(msg).toContain("Race");
    expect(msg).not.toContain("{fields}");
    // The raw field names the browser posted are never shown to the user.
    expect(msg).not.toContain("dogName");
  });

  test("an absent preference resolves to FR, a stored 'en' resolves to EN", () => {
    expect(langFor(null)).toBe("fr");
    expect(langFor(undefined)).toBe("fr");
    expect(langFor("en")).toBe("en");
    expect(validationMessageFor("auth.err.loginRequired", null)).toBe(t("auth.err.loginRequired", "fr"));
    expect(validationMessageFor("auth.err.loginRequired", "en")).toBe(t("auth.err.loginRequired", "en"));
  });

  test("no user-facing validation message is left as a hard-coded English sentence", () => {
    // The exact strings the 2026-12-12 E2E saw / the handlers used to return.
    for (const [file, needle] of [
      ["dog-profile-handler.ts", "Please complete the required field"],
      ["dog-profile-handler.ts", "Please choose a valid size"],
      ["dog-profile-handler.ts", "Please choose a valid energy level"],
      ["match-api-handler.ts", 'badJson("dogId is required"'],
      ["match-api-handler.ts", 'badJson("confirmation required"'],
    ] as const) {
      expect(read(file)).not.toContain(needle);
    }
  });
});
