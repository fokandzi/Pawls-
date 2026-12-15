/**
 * Hermetic tests for the platform minimum age (MIN_AGE_YEARS = 18).
 *
 *   bun test src/lib/auth/min-age.test.ts
 *
 * Pure calendar arithmetic — no database, no network, no module mocking, so it
 * behaves identically under `bun test` and the Node hermetic runner.
 *
 * Covered: 17y364d refused, exactly 18 accepted, 18y-1d refused, an
 * implausible date refused, and the date-of-birth `max` attribute matching the
 * rule on a fixed "today" (including a Feb 29 birthday).
 */
import { describe, expect, test } from "bun:test";
import { MIN_AGE_YEARS, maxDobForMinAge, meetsMinAge } from "./min-age";

const NOW = new Date(Date.UTC(2026, 11, 13)); // 2026-12-13

describe("MIN_AGE_YEARS", () => {
  test("is 18", () => {
    expect(MIN_AGE_YEARS).toBe(18);
  });
});

describe("meetsMinAge", () => {
  test("refuses 17 years and 364 days", () => {
    expect(meetsMinAge("2008-12-14", NOW)).toBe(false);
  });

  test("accepts exactly 18 years old (same day)", () => {
    expect(meetsMinAge("2008-12-13", NOW)).toBe(true);
  });

  test("refuses one day short of 18 across a leap-year span", () => {
    // 2008-03-01 on 2026-02-28 is 17y364d, with 2008/2012/2016/2020/2024 leap days in between.
    expect(meetsMinAge("2008-03-01", new Date(Date.UTC(2026, 1, 28)))).toBe(false);
    expect(meetsMinAge("2008-03-01", new Date(Date.UTC(2026, 2, 1)))).toBe(true);
  });

  test("accepts comfortably older users", () => {
    expect(meetsMinAge("1990-01-01", NOW)).toBe(true);
  });

  test("refuses malformed or impossible dates", () => {
    expect(meetsMinAge("2010-02-30", NOW)).toBe(false);
    expect(meetsMinAge("13/12/2000", NOW)).toBe(false);
    expect(meetsMinAge("", NOW)).toBe(false);
  });

  test("Feb 29 birthday is accepted on Mar 1 of the 18th year", () => {
    expect(meetsMinAge("2008-02-29", new Date(Date.UTC(2026, 2, 1)))).toBe(true);
  });
});

describe("maxDobForMinAge", () => {
  test("is today minus 18 years on a fixed date", () => {
    expect(maxDobForMinAge(NOW)).toBe("2008-12-13");
  });

  test("the max attribute agrees with the server rule", () => {
    const max = maxDobForMinAge(NOW);
    expect(meetsMinAge(max, NOW)).toBe(true);
    expect(meetsMinAge("2008-12-14", NOW)).toBe(false);
  });
});
