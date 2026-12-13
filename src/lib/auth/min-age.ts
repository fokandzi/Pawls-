/**
 * Single source of truth for the platform minimum age.
 *
 * Pawls is adults-only: 18 is the age of majority in France (and in every
 * market we serve). Every place that states or enforces a minimum age derives
 * from MIN_AGE_YEARS — the server-side registration check
 * (src/auth-handler.ts) and the date-of-birth input's `max` attribute
 * (src/lib/auth/pages.ts, src/routes/register.tsx).
 */
export const MIN_AGE_YEARS = 18;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Latest date of birth (YYYY-MM-DD, UTC calendar) that satisfies
 * MIN_AGE_YEARS at `now`. A Feb 29 birthday is clamped to Feb 28 in
 * non-leap years rather than rolling into March.
 */
export function maxDobForMinAge(now: Date = new Date()): string {
  const year = now.getUTCFullYear() - MIN_AGE_YEARS;
  const month = now.getUTCMonth();
  const lastDayOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(now.getUTCDate(), lastDayOfMonth);
  return `${year}-${pad2(month + 1)}-${pad2(day)}`;
}

/** True when `dob` (YYYY-MM-DD) is old enough on the calendar date `now`. */
export function meetsMinAge(dob: string, now: Date = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return false;
  const [y, m, d] = dob.split("-").map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  if (
    parsed.getUTCFullYear() !== y ||
    parsed.getUTCMonth() !== m - 1 ||
    parsed.getUTCDate() !== d
  ) {
    return false;
  }
  // ISO dates compare correctly as strings.
  return dob <= maxDobForMinAge(now);
}
