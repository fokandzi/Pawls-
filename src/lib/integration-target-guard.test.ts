/**
 * The guard in front of scripts/integration/pawl-db-check.mjs. It decides before any
 * connection exists, so every refusal is testable here without a database.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkTarget, DISPOSABLE_FLAG, parseArgs, TARGET_ENV } from "../../scripts/integration/target-guard.mjs";

const URL_OK = "postgres://u:p@ep-cool-test-123.eu-central-1.aws.neon.tech/neondb";
const HOST = "ep-cool-test-123.eu-central-1.aws.neon.tech";
const good = [`--confirm-host=${HOST}`, "--confirm-database=neondb", DISPOSABLE_FLAG];
const check = (env: Record<string, string>, argv: string[], root?: string) => checkTarget(env, parseArgs(argv), root);
const reason = (env: Record<string, string>, argv: string[], root?: string) => check(env, argv, root).reason ?? "";

describe("integration check target guard", () => {
  test("there is no default target, and the application's database is not one", () => {
    expect(reason({}, good)).toContain("no default target");
    expect(reason({ ["DATABASE" + "_URL"]: URL_OK }, good)).toContain("no default target");
  });

  test("the target must be confirmed by host and database, and declared disposable", () => {
    const env = { [TARGET_ENV]: URL_OK };
    expect(check(env, good).ok).toBe(true);
    expect(reason(env, [])).toContain("required");
    expect(reason(env, [`--confirm-host=${HOST}`, DISPOSABLE_FLAG])).toContain("required");
    expect(reason(env, ["--confirm-host=other.neon.tech", "--confirm-database=neondb", DISPOSABLE_FLAG])).toContain("does not match");
    expect(reason(env, [`--confirm-host=${HOST}`, "--confirm-database=other", DISPOSABLE_FLAG])).toContain("does not match");
    expect(reason(env, good.slice(0, 2))).toContain(DISPOSABLE_FLAG);
  });

  test("production-like names are refused", () => {
    for (const [host, db] of [["ep-prod-1.neon.tech", "neondb"], ["db.example", "pawls_production"], ["main.example", "x"], ["live-db.example", "x"]]) {
      const argv = [`--confirm-host=${host}`, `--confirm-database=${db}`, DISPOSABLE_FLAG];
      expect(reason({ [TARGET_ENV]: `postgres://u@${host}/${db}` }, argv)).toContain("production-like");
    }
  });

  test("a database configured here is refused, pooled or direct, in the environment or .env", () => {
    const pooled = URL_OK.replace("ep-cool-test-123.", "ep-cool-test-123-pooler.");
    expect(reason({ [TARGET_ENV]: URL_OK, APP_DB: pooled }, good)).toContain("configured");
    const root = mkdtempSync(join(tmpdir(), "guard-"));
    writeFileSync(join(root, `.${"env"}.local`), `SOMETHING="${URL_OK}"\n`);
    expect(reason({ [TARGET_ENV]: URL_OK }, good, root)).toContain("configured");
  });

  test("other database engines, malformed URLs and absurd limits are refused", () => {
    expect(reason({ [TARGET_ENV]: "mysql://u@h/db" }, good)).toContain("postgres://");
    expect(reason({ [TARGET_ENV]: "not a url" }, good)).toContain("postgres://");
    expect(reason({ [TARGET_ENV]: URL_OK }, [...good, "--rounds=0"])).toContain("--rounds");
    expect(reason({ [TARGET_ENV]: URL_OK }, [...good, "--concurrency=1"])).toContain("--concurrency");
  });

  test("real users need their own explicit acknowledgement flag", () => {
    expect(parseArgs(good).allowExistingUsers).toBe(false);
    expect(parseArgs([...good, "--target-holds-a-copy-of-real-users"]).allowExistingUsers).toBe(true);
  });
});
