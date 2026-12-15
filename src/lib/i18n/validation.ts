/**
 * Server-side validation copy — the single i18n entry point for messages a
 * native form POST renders back to the user.
 *
 * WHY THIS EXISTS (2026-12-13, E2E flow 5)
 * The pre-SSR form handlers answered validation failures with hard-coded
 * ENGLISH text ("Please complete the required fields: …"), so a French user
 * submitting an incomplete dog profile got an English sentence — while every
 * React route was already FR-first. The copy now lives in the dictionaries
 * (src/lib/i18n/fr.ts, en.ts) and is resolved here, FR by default.
 *
 * WHY NOT `pageLang` / `fill` FROM src/lib/auth/pages
 * That module imports the session layer, and therefore the database, which
 * would make this module — and any hermetic test of the copy — need a live DB.
 * This module imports the dictionaries and nothing else.
 */
import { t, normalizeLang, DEFAULT_LANG, type Lang } from ".";

/**
 * Language for a request's validation copy: the signed-in user's PERSISTED
 * preference, FR when absent (never Accept-Language — the same rule the routes
 * and the auth pages follow, so a form and its result always agree).
 */
export function langFor(preferredLanguage: string | null | undefined): Lang {
  return normalizeLang(preferredLanguage ?? null, DEFAULT_LANG);
}

/** Fill `{placeholders}` — same convention as the UI dictionaries. */
export function fillTemplate(
  template: string,
  args: Record<string, string | number> = {},
): string {
  let out = template;
  for (const [k, v] of Object.entries(args)) out = out.replaceAll(`{${k}}`, String(v));
  return out;
}

/** Localised validation message for an explicit language. */
export function validationMessage(
  key: string,
  lang: Lang,
  args: Record<string, string | number> = {},
): string {
  return fillTemplate(t(key, lang), args);
}

/** Localised validation message for a persisted `preferred_language` value. */
export function validationMessageFor(
  key: string,
  preferredLanguage: string | null | undefined,
  args: Record<string, string | number> = {},
): string {
  return validationMessage(key, langFor(preferredLanguage), args);
}
