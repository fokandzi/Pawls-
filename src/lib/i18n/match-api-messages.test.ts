/**
 * Regression: every user-facing `message` the Match API returns is FRENCH-FIRST
 * through the i18n dictionary. /match/matches and /match/conversations display
 * `data.message` verbatim, so a hard-coded English sentence reached French users
 * ("Please log in to continue.", "We couldn't load your matches right now…").
 *
 * Hermetic: reads source files and the dictionaries only, no DB, no network.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { t } from ".";

const root = join(import.meta.dirname, "..", "..", "..");
const handler = readFileSync(join(root, "match-api-handler.ts"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .filter((l) => !l.trim().startsWith("//"))
  .join("\n");

const KEYS = [
  "auth.err.loginRequired",
  "match.err.discoveryUnavailable",
  "match.err.matchesUnavailable",
  "match.err.swipeUnavailable",
  "match.err.saveUnavailable",
  "match.err.deleteUnavailable",
  "match.err.conversationsUnavailable",
  "match.err.conversationStartUnavailable",
  "match.err.conversationNotFound",
  "match.err.requestUnavailable",
];

describe("Match API messages are French-first via i18n", () => {
  for (const key of KEYS) {
    test(`${key}: FR and EN copy exist, differ, and the handler uses the key`, () => {
      const fr = t(key, "fr");
      const en = t(key, "en");
      expect(fr).not.toBe(key);
      expect(en).not.toBe(key);
      expect(fr).not.toBe(en);
      expect(handler.includes(`validationMessage("${key}", lang)`)).toBe(true);
    });
  }

  test("no hard-coded English `message:` left, except the bilingual 429 body", () => {
    const literals = [...handler.matchAll(/message: "([^"]*)"/g)].map((m) => m[1]);
    expect(literals).toEqual(["Too many requests — please try again later."]);
  });

  test("/api/match/lang no longer shadows the request language (TDZ)", () => {
    const block = handler.slice(handler.indexOf('case "/api/match/lang"'), handler.indexOf("Messaging: conversation list"));
    expect(/const lang\b/.test(block)).toBe(false);
    expect(block.includes("const requestedLang")).toBe(true);
  });
});
