#!/usr/bin/env node
// Runs the hermetic suites under Bun with the protections of run.mjs.
//
//   node scripts/hermetic-test/bun-run.mjs [suite.test.ts ...]
//
// Never `bun test` directly, even with a file name: Bun loads .env by itself, so
// the suite would see real credentials, and nothing blocks the network. This launcher
// passes --no-env-file, starts Bun with an allowlisted environment, and preloads
// bun-guard.ts, which refuses to continue unless every network path is closed.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_SUITES, usesNetworkDatabase } from "./suites.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const suites = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_SUITES;

for (const suite of suites) {
  const file = resolve(repo, suite);
  if (!existsSync(file)) throw new Error(`HERMETIC: no such suite ${file}`);
  if (usesNetworkDatabase(readFileSync(file, "utf8"))) {
    throw new Error(`HERMETIC: refusing ${suite} — it reads .env / DATABASE_URL (network database suite)`);
  }
}

const bun = process.env.PAWLS_BUN_BIN || "bun";
const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? "/tmp", NODE_ENV: "test" };
const run = spawnSync(
  bun,
  // PGlite's start and migrations run in a beforeAll, past Bun's 5 s default on a slow machine.
  ["--no-env-file", "test", "--timeout", "60000", "--preload", join(here, "bun-guard.ts"), ...suites.map((s) => `./${s}`)],
  { cwd: repo, env, stdio: "inherit" },
);
if (run.error) throw run.error;
process.exit(run.status ?? 1);
