// Decides whether scripts/integration/pawl-db-check.mjs may touch a database.
// Pure: it opens nothing, and every refusal happens before a connection exists.
//
// The check never reads DATABASE_URL as a target, because that is the application's
// database. The target must be named twice, in a dedicated variable and on the
// command line, and anything resembling a configured or production database is
// refused. The server-side marker (see MARKER_SQL) is the third, independent proof.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const TARGET_ENV = ["PAWLS_ITEST", "DATABASE", "URL"].join("_");
export const DISPOSABLE_FLAG = "--i-created-this-database-to-be-destroyed";
export const MARKER_TABLE = "pawls_itest_disposable";
export const MARKER_SQL = `CREATE TABLE ${MARKER_TABLE} (confirmed_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
INSERT INTO ${MARKER_TABLE} (confirmed_by) VALUES ('<your name>');`;

const PRODUCTION_WORDS = /(^|[^a-z0-9])(prod|production|live|main)([^a-z0-9]|$)/i;

export function identity(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    return null;
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return null;
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!url.hostname || !database) return null;
  const host = url.hostname.toLowerCase();
  // Neon's pooled and direct hosts are the same database.
  return { host, port: url.port || "5432", database, key: `${host.replace("-pooler.", ".")}/${database}` };
}

/** Connection strings the application or this checkout is configured with. */
export function configuredDatabases(env, repoRoot) {
  const found = [];
  for (const [key, value] of Object.entries(env)) {
    if (key !== TARGET_ENV && /^postgres(ql)?:\/\//i.test(String(value))) found.push(value);
  }
  if (repoRoot && existsSync(repoRoot)) {
    for (const file of readdirSync(repoRoot)) {
      if (!/^\.env/.test(file)) continue;
      for (const m of readFileSync(join(repoRoot, file), "utf8").matchAll(/postgres(?:ql)?:\/\/[^\s"']+/gi)) found.push(m[0]);
    }
  }
  return found;
}

export function parseArgs(argv) {
  const value = (name) => argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
  return {
    host: value("--confirm-host"),
    database: value("--confirm-database"),
    disposable: argv.includes(DISPOSABLE_FLAG),
    applyMigrations: argv.includes("--apply-migrations"),
    allowExistingUsers: argv.includes("--target-holds-a-copy-of-real-users"),
    rounds: Number(value("--rounds") ?? 40),
    concurrency: Number(value("--concurrency") ?? 12),
  };
}

/** Throws nothing: returns { ok: false, reason } or { ok: true, target }. */
export function checkTarget(env, args, repoRoot) {
  const refuse = (reason) => ({ ok: false, reason });
  const raw = env[TARGET_ENV];
  if (!raw) return refuse(`${TARGET_ENV} is not set. There is no default target.`);
  const target = identity(raw);
  if (!target) return refuse(`${TARGET_ENV} is not a postgres:// URL with a host and a database name.`);
  if (!args.host || !args.database) return refuse("--confirm-host and --confirm-database are required.");
  if (args.host.toLowerCase() !== target.host || args.database !== target.database) {
    return refuse(`The confirmation does not match the URL, which points at ${target.host}/${target.database}.`);
  }
  if (!args.disposable) return refuse(`${DISPOSABLE_FLAG} is required.`);
  if (PRODUCTION_WORDS.test(target.host) || PRODUCTION_WORDS.test(target.database)) {
    return refuse(`${target.host}/${target.database} has a production-like name. Use a database created for this check.`);
  }
  for (const other of configuredDatabases(env, repoRoot)) {
    if (identity(other)?.key === target.key) {
      return refuse(`${target.host}/${target.database} is the database this environment or checkout is configured with.`);
    }
  }
  if (!Number.isInteger(args.rounds) || args.rounds < 1 || args.rounds > 200) return refuse("--rounds must be 1 to 200.");
  if (!Number.isInteger(args.concurrency) || args.concurrency < 2 || args.concurrency > 40) return refuse("--concurrency must be 2 to 40.");
  return { ok: true, target };
}
