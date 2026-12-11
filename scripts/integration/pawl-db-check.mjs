#!/usr/bin/env node
// Add a Pawl — concurrency check against a REAL, DISPOSABLE Postgres.
//
// PGlite has one connection, so the hermetic suites cannot show what parallel
// transactions do. This drives the application's own functions (confirmFriendship,
// rotateInvite, blockUser, unblockUser, messaging) in parallel on real connections.
//
// It writes to the target, so it refuses to start unless all of these hold:
//   1. the URL is in PAWLS_ITEST_DATABASE_URL (DATABASE_URL and .env are never used);
//   2. --confirm-host and --confirm-database repeat the URL's host and database;
//   3. --i-created-this-database-to-be-destroyed is present;
//   4. the name is not production-like, and is not a database configured in this
//      environment or in this checkout's .env files;
//   5. the database holds the marker table, created by a person, in advance:
//        CREATE TABLE pawls_itest_disposable (confirmed_by TEXT NOT NULL,
//          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
//        INSERT INTO pawls_itest_disposable (confirmed_by) VALUES ('<your name>');
//   6. if it holds real users (a Neon branch of production does), also
//      --target-holds-a-copy-of-real-users.
//
//   PAWLS_ITEST_DATABASE_URL='postgres://…' node scripts/integration/pawl-db-check.mjs \
//     --confirm-host=<host> --confirm-database=<database> \
//     --i-created-this-database-to-be-destroyed [--apply-migrations] \
//     [--rounds=40] [--concurrency=12]
//
// Exit codes: 0 all checks passed, 1 a check failed, 2 refused, 3 target not ready.
// Provider credentials are removed, and sockets may reach only the target.
import { createRequire, registerHooks, syncBuiltinESMExports } from "node:module";
import net from "node:net";
import childProcess from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkTarget, MARKER_SQL, MARKER_TABLE, parseArgs, TARGET_ENV } from "./target-guard.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");

const args = parseArgs(process.argv.slice(2));
const verdict = checkTarget(process.env, args, repo);
if (!verdict.ok) {
  console.error(`REFUSED: ${verdict.reason}\nNothing was contacted. See the header of this script.`);
  process.exit(2);
}
const { target } = verdict;
const connectionString = process.env[TARGET_ENV];

const scrubSecrets = (text) => String(text).split(connectionString).join("<target>");
for (const key of Object.keys(process.env)) {
  if (/DATABASE|^PG|NEON|STRIPE|RESEND|UPLOADTHING|REVENUECAT|POSTHOG|VERCEL|MAIL_FROM|ATTRIBUTION/i.test(key)) {
    if (key !== "PAWLS_ITEST_PG_MODULE") delete process.env[key];
  }
}
process.env.DATABASE_URL = connectionString;
process.env.NODE_ENV = "test";
globalThis.require = createRequire(import.meta.url);

// ── Network: the target and nothing else ────────────────────────────────────
const isNeon = target.host.endsWith(".neon.tech");
const allowedHosts = new Set([target.host]);
// The HTTP driver may post to api.<region…> rather than to the compute host.
if (isNeon) allowedHosts.add(`api.${target.host.split(".").slice(1).join(".")}`);

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const host = new URL(typeof input === "string" ? input : (input.url ?? String(input))).hostname;
  if (!allowedHosts.has(host)) throw new Error(`ITEST: outbound fetch to ${host} blocked`);
  return realFetch(input, init);
};
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...callArgs) {
  const first = Array.isArray(callArgs[0]) ? callArgs[0][0] : callArgs[0];
  const host =
    typeof first === "object" && first !== null
      ? (first.host ?? first.hostname)
      : typeof callArgs[1] === "string"
        ? callArgs[1]
        : undefined;
  if (!allowedHosts.has(host)) throw new Error(`ITEST: socket to ${host ?? "a local path"} blocked`);
  return realConnect.apply(this, callArgs);
};
const blockedProcess = () => {
  throw new Error("ITEST: child process blocked");
};
for (const fn of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  childProcess[fn] = blockedProcess;
}
syncBuiltinESMExports();

for (const [name, probe] of Object.entries({
  fetch: () => fetch("https://example.com"),
  socket: () => net.connect(443, "example.com"),
  process: () => childProcess.spawn("curl", ["https://example.com"]),
})) {
  let refused = false;
  try {
    await probe();
  } catch (e) {
    refused = String(e?.message ?? e).includes("ITEST");
  }
  if (!refused) throw new Error(`self-check failed: ${name} was not blocked`);
}

// ── The application's own code, on the target ───────────────────────────────
const dbUrl = pathToFileURL(join(repo, "src", "db.ts")).href;
const pgDbUrl = pathToFileURL(join(here, "pg-db.mjs")).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const candidates = [specifier];
    if ((specifier.startsWith(".") || specifier.startsWith("/")) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      candidates.push(`${specifier}.ts`, `${specifier}/index.ts`);
    }
    let lastErr;
    for (const c of candidates) {
      try {
        const r = nextResolve(c, context);
        return r.url === dbUrl && !isNeon ? { url: pgDbUrl, shortCircuit: true } : r;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  },
  load(url, context, nextLoad) {
    const r = nextLoad(url, context);
    if (url.startsWith("file:") && /\.tsx?$/.test(url) && r.source) {
      const text = typeof r.source === "string" ? r.source : Buffer.from(r.source).toString("utf8");
      if (/import\.meta\.dir\b/.test(text)) {
        return { ...r, source: text.replace(/import\.meta\.dir\b/g, "import.meta.dirname") };
      }
    }
    return r;
  },
});

process.env.PAWLS_ITEST_POOL = String(args.concurrency + 6);
const db = await import(isNeon ? dbUrl : pgDbUrl);
const q = db.sql();
const stop = async (code) => {
  await db.closeDb?.().catch(() => {});
  process.exit(code);
};

// ── Server-side proof of disposability, before the first write ──────────────
const [{ name: serverDatabase }] = await q.query("SELECT current_database() AS name");
if (serverDatabase !== target.database) {
  console.error(`REFUSED: connected to ${serverDatabase}, not ${target.database}.`);
  await stop(2);
}
const [{ present }] = await q.query("SELECT to_regclass($1) IS NOT NULL AS present", [MARKER_TABLE]);
const markers = present ? await q.query(`SELECT confirmed_by FROM ${MARKER_TABLE} LIMIT 1`) : [];
if (!markers.length) {
  console.error(
    `NOT READY: ${target.host}/${target.database} has no marker, so it is treated as not disposable.\n` +
      `If, and only if, it really is, run this on it first:\n\n${MARKER_SQL}`,
  );
  await stop(3);
}

async function applyMigrations() {
  await q.query("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW())");
  const applied = new Set((await q.query("SELECT version FROM schema_migrations")).map((r) => String(r.version)));
  const dir = join(repo, "src", "db", "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (applied.has(file)) continue;
    const text = readFileSync(join(dir, file), "utf8").split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");
    for (const stmt of text.split(";").map((s) => s.trim()).filter(Boolean)) await q.query(stmt);
    await q.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
    console.log(`  migrated ${file}`);
  }
  // A database built from migrations alone lacks the runtime columns of schema.ts.
  await q.query(`ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS owner_name TEXT,
    ADD COLUMN IF NOT EXISTS dog_name TEXT, ADD COLUMN IF NOT EXISTS breed TEXT,
    ADD COLUMN IF NOT EXISTS age INTEGER, ADD COLUMN IF NOT EXISTS size TEXT,
    ADD COLUMN IF NOT EXISTS energy_level TEXT, ADD COLUMN IF NOT EXISTS temperament TEXT,
    ADD COLUMN IF NOT EXISTS bio TEXT, ADD COLUMN IF NOT EXISTS photo_url TEXT,
    ADD COLUMN IF NOT EXISTS location TEXT, ADD COLUMN IF NOT EXISTS is_demo BOOLEAN DEFAULT false`);
}
if (args.applyMigrations) await applyMigrations();

const [{ ready }] = await q.query(
  "SELECT to_regclass('pawl_friendships') IS NOT NULL AND to_regclass('pawl_invites') IS NOT NULL AND to_regclass('blocks') IS NOT NULL AS ready",
);
if (!ready) {
  console.error("NOT READY: migrations are missing. Add --apply-migrations to apply them to this target.");
  await stop(3);
}
const [{ real }] = await q.query("SELECT count(*)::int AS real FROM users WHERE is_test = false");
if (real > 0 && !args.allowExistingUsers) {
  console.error(`REFUSED: this database holds ${real} real users. If it is a disposable copy, add --target-holds-a-copy-of-real-users.`);
  await stop(2);
}

const core = await import(pathToFileURL(join(repo, "src", "lib", "pawl-core.ts")).href);
const safety = await import(pathToFileURL(join(repo, "src", "lib", "safety-core.ts")).href);
const messages = await import(pathToFileURL(join(repo, "src", "lib", "message-core.ts")).href);

// ── Fixtures: synthetic is_test rows, removed at the end ────────────────────
const RUN = `${Date.now().toString(36)}-${process.pid}`;
const DOMAIN = "pawls-itest.invalid";
let seq = 0;
async function user(name = "itest") {
  const [row] = await q`
    INSERT INTO users (email, name, email_verified_at, is_test, role)
    VALUES (${`${name}-${RUN}-${++seq}@${DOMAIN}`}, ${name}, NOW(), true, 'user') RETURNING id`;
  return Number(row.id);
}
async function dogOf(userId) {
  const [row] = await q`
    INSERT INTO dog_profiles (user_id, owner_name, dog_name, breed, age, size, energy_level, temperament, location, source, is_demo, profile_visibility)
    VALUES (${userId}, 'Itest', 'Itest dog', 'Mixed', 3, 'medium', 'high', 'calm', 'nowhere', 'user', false, 'public')
    RETURNING id`;
  return Number(row.id);
}
async function host() {
  const id = await user("host");
  const dogId = await dogOf(id);
  const invite = await core.getOrCreateInvite(id, dogId);
  if (!invite.ok) throw new Error(`fixture invite failed: ${invite.error}`);
  return { id, dogId, token: invite.token };
}
const friendships = (a, b) => q`
  SELECT state, removed_by_user_id, user_low_id, user_high_id FROM pawl_friendships
  WHERE user_low_id = LEAST(${a}::int, ${b}::int) AND user_high_id = GREATEST(${a}::int, ${b}::int)`;
const blocksBetween = (a, b) => q`
  SELECT 1 FROM blocks WHERE (blocker_user_id = ${a} AND blocked_user_id = ${b})
                          OR (blocker_user_id = ${b} AND blocked_user_id = ${a})`;
const parallel = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * confirmFriendship reads several times before its INSERT, so a rival started at
 * the same instant always wins and the interleaving under test never happens. The
 * rival is therefore delayed by a random part of a measured confirmation, whatever
 * the latency of the target. A race that never goes both ways proves nothing, so
 * raceWasExercised turns that into a failure instead of a pass.
 */
async function confirmationMs() {
  const h = await host();
  const viewer = await user("viewer");
  const started = performance.now();
  await core.confirmFriendship(viewer, true, h.token);
  return performance.now() - started;
}
function raceWasExercised(wins, total, what) {
  assert(wins > 0 && wins < total, `inconclusive: ${what} ${wins}/${total} times; both outcomes are needed. Raise --rounds.`);
}

const results = [];
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    console.log(`  pass  ${name} (${Date.now() - started} ms)${detail ? ` — ${detail}` : ""}`);
  } catch (err) {
    results.push({ name, ok: false });
    console.log(`  FAIL  ${name}\n        ${scrubSecrets(err?.stack ?? err).split("\n").slice(0, 4).join("\n        ")}`);
  }
}

// ── Checks ──────────────────────────────────────────────────────────────────
console.log(`Target: ${target.host}/${target.database} (${isNeon ? "Neon HTTP driver, src/db.ts" : "node-postgres"}); ${real} real users present, never touched`);
console.log(`Rounds ${args.rounds}, concurrency ${args.concurrency}\n`);
const { rounds, concurrency } = args;

await check("the parallelism is real: separate backends overlap in time", async () => {
  const started = Date.now();
  const rows = await parallel(concurrency, () => q`SELECT pg_backend_pid() AS pid, pg_sleep(0.25)`);
  const elapsed = Date.now() - started;
  const pids = new Set(rows.map((r) => r[0].pid));
  assert(pids.size > 1, `all queries used one backend (${pids.size})`);
  assert(elapsed < 250 * concurrency * 0.8, `queries ran one after another (${elapsed} ms)`);
  return `${pids.size} backends, ${concurrency} sleeps of 250 ms took ${elapsed} ms`;
});

await check("one account confirming the same QR in parallel makes one friendship", async () => {
  for (let r = 0; r < rounds; r++) {
    const h = await host();
    const viewer = await user("viewer");
    const out = await parallel(concurrency, () => core.confirmFriendship(viewer, true, h.token));
    const created = out.filter((o) => o.status === "created").length;
    assert(created === 1, `round ${r}: ${created} created, statuses ${out.map((o) => o.status)}`);
    assert(out.every((o) => o.status === "created" || o.status === "already"), `round ${r}: ${out.map((o) => o.status)}`);
    assert((await friendships(h.id, viewer)).length === 1, `round ${r}: duplicate rows`);
  }
});

await check("many owners scanning one QR at once each get their own friendship", async () => {
  const h = await host();
  const viewers = await parallel(concurrency, () => user("viewer"));
  const out = await Promise.all(viewers.map((v) => core.confirmFriendship(v, true, h.token)));
  assert(out.every((o) => o.status === "created"), `statuses ${out.map((o) => o.status)}`);
  const [{ n }] = await q`SELECT count(*)::int AS n FROM pawl_friendships WHERE inviter_user_id = ${h.id} AND state = 'active'`;
  assert(n === concurrency, `${n} rows for ${concurrency} owners`);
});

await check("two owners scanning each other's QR at once make one canonical row", async () => {
  for (let r = 0; r < rounds; r++) {
    const [a, b] = [await host(), await host()];
    const out = await Promise.all([core.confirmFriendship(a.id, true, b.token), core.confirmFriendship(b.id, true, a.token)]);
    const rows = await friendships(a.id, b.id);
    assert(rows.length === 1, `round ${r}: ${rows.length} rows`);
    assert(rows[0].user_low_id < rows[0].user_high_id, `round ${r}: not canonical`);
    assert(out.filter((o) => o.status === "created").length === 1, `round ${r}: ${out.map((o) => o.status)}`);
  }
});

await check("parallel first use of a dog's QR makes one invitation", async () => {
  for (let r = 0; r < rounds; r++) {
    const id = await user("host");
    const dogId = await dogOf(id);
    const out = await parallel(concurrency, () => core.getOrCreateInvite(id, dogId));
    assert(out.every((o) => o.ok), `round ${r}: ${JSON.stringify(out.filter((o) => !o.ok))}`);
    assert(new Set(out.map((o) => o.token)).size === 1, `round ${r}: different tokens returned`);
    const rows = await q`SELECT 1 FROM pawl_invites WHERE dog_id = ${dogId}`;
    assert(rows.length === 1, `round ${r}: ${rows.length} invitations`);
  }
});

await check("parallel rotations leave exactly one live code and never error", async () => {
  for (let r = 0; r < rounds; r++) {
    const h = await host();
    const out = await parallel(concurrency, () => core.rotateInvite(h.id, h.dogId));
    assert(out.every((o) => o.ok), `round ${r}: ${JSON.stringify(out.filter((o) => !o.ok))}`);
    const live = await q`SELECT token FROM pawl_invites WHERE dog_id = ${h.dogId} AND revoked_at IS NULL`;
    assert(live.length === 1, `round ${r}: ${live.length} live codes`);
    assert((await core.loadInvite(h.token)).revoked, `round ${r}: the original code still works`);
  }
});

await check("a rotation racing a confirmation stays consistent, and the old code dies", async () => {
  let friended = 0;
  const span = await confirmationMs();
  for (let r = 0; r < rounds; r++) {
    const h = await host();
    const viewer = await user("viewer");
    const [confirm] = await Promise.all([
      core.confirmFriendship(viewer, true, h.token),
      sleep(Math.random() * span * 0.5).then(() => core.rotateInvite(h.id, h.dogId)),
    ]);
    assert(["created", "revoked", "invalid", "unavailable"].includes(confirm.status), `round ${r}: ${confirm.status}`);
    const rows = await friendships(h.id, viewer);
    assert(rows.length === (confirm.status === "created" ? 1 : 0), `round ${r}: ${rows.length} rows for ${confirm.status}`);
    friended += rows.length;
    const late = await user("late");
    assert((await core.confirmFriendship(late, true, h.token)).status === "revoked", `round ${r}: dead code accepted`);
  }
  raceWasExercised(friended, rounds, "the confirmation won");
  return `${friended}/${rounds} confirmations won the race`;
});

await check("the database itself refuses duplicates, mirrors, self-friendship and two live codes", async () => {
  const h = await host();
  const viewer = await user("viewer");
  await core.confirmFriendship(viewer, true, h.token);
  const [low, high] = h.id < viewer ? [h.id, viewer] : [viewer, h.id];
  const code = (p) => p.then(() => "no error", (e) => e.code);
  assert((await code(q`INSERT INTO pawl_friendships (user_low_id, user_high_id, inviter_user_id) VALUES (${low}, ${high}, ${h.id})`)) === "23505", "duplicate accepted");
  assert((await code(q`INSERT INTO pawl_friendships (user_low_id, user_high_id, inviter_user_id) VALUES (${high}, ${low}, ${h.id})`)) === "23514", "mirrored pair accepted");
  assert((await code(q`INSERT INTO pawl_friendships (user_low_id, user_high_id, inviter_user_id) VALUES (${low}, ${low}, ${h.id})`)) === "23514", "self-friendship accepted");
  assert((await code(q`INSERT INTO pawl_invites (token, dog_id, owner_user_id) VALUES (${`itest-${RUN}`}, ${h.dogId}, ${h.id})`)) === "23505", "second live code accepted");
});

await check("a block racing a confirmation always ends in no contact, and unblock revives nothing", async () => {
  let beside = 0;
  let friended = 0;
  const span = await confirmationMs();
  for (let r = 0; r < rounds; r++) {
    const h = await host();
    const viewer = await user("viewer");
    const blocker = r % 2 ? h.id : viewer;
    const blocked = r % 2 ? viewer : h.id;
    const [, block] = await Promise.all([
      core.confirmFriendship(viewer, true, h.token),
      sleep(Math.random() * span * 1.3).then(() => safety.blockUser(blocker, true, blocked)),
    ]);
    assert(block.ok, `round ${r}: block failed: ${block.error}`);
    assert((await blocksBetween(h.id, viewer)).length === 1, `round ${r}: no block row`);
    const after = await friendships(h.id, viewer);
    friended += after.length;
    beside += after.filter((f) => f.state === "active").length;
    for (const [me, other] of [[h.id, viewer], [viewer, h.id]]) {
      assert((await core.friendsForUser(me, true)).length === 0, `round ${r}: still listed as a friend`);
      assert(!(await messages.getOrCreateConversation(me, true, other)).ok, `round ${r}: conversation opened through a block`);
    }
    assert((await core.inviteStateFor(await core.loadInvite(h.token), viewer, true)) === "unavailable", `round ${r}: invitation usable through a block`);
    const unblock = await safety.unblockUser(blocker, blocked);
    assert(unblock.ok, `round ${r}: unblock failed: ${unblock.error}`);
    assert((await friendships(h.id, viewer)).every((f) => f.state === "removed"), `round ${r}: friendship active after unblock`);
    assert(!(await messages.getOrCreateConversation(viewer, true, h.id)).ok, `round ${r}: messaging open after unblock`);
  }
  raceWasExercised(friended, rounds, "a friendship row was written before the block");
  return `${friended}/${rounds} confirmations landed around the block; ${beside} left an active row beside it (every gate refused it, and unblock swept it)`;
});

await check("parallel blocks make one row, and an unblock racing a re-scan of an old QR stays closed", async () => {
  for (let r = 0; r < rounds; r++) {
    const h = await host();
    const viewer = await user("viewer");
    assert((await core.confirmFriendship(viewer, true, h.token)).status === "created", `round ${r}: fixture`);
    const out = await parallel(4, () => safety.blockUser(h.id, true, viewer));
    assert(out.every((o) => o.ok), `round ${r}: ${JSON.stringify(out)}`);
    assert((await blocksBetween(h.id, viewer)).length === 1, `round ${r}: duplicate block`);
    const [severed] = await friendships(h.id, viewer);
    assert(severed.state === "removed" && Number(severed.removed_by_user_id) === h.id, `round ${r}: the block did not end the friendship`);
    await Promise.all([safety.unblockUser(h.id, viewer), core.confirmFriendship(viewer, true, h.token)]);
    assert((await friendships(h.id, viewer))[0].state === "removed", `round ${r}: old QR revived the friendship`);
  }
});

await check("after an unblock only a new QR and a new confirmation reconnect; the thread stays closed until then", async () => {
  const h = await host();
  const viewer = await user("viewer");
  assert((await core.confirmFriendship(viewer, true, h.token)).status === "created", "fixture");
  const opened = await messages.getOrCreateConversation(viewer, true, h.id);
  assert(opened.ok, "fixture conversation");
  assert((await messages.sendMessage(viewer, opened.conversationId, "bonjour")).ok, "fixture message");
  await safety.blockUser(h.id, true, viewer);
  assert(!(await messages.sendMessage(viewer, opened.conversationId, "encore")).ok, "sent through a block");
  await safety.unblockUser(h.id, viewer);
  assert(!(await messages.sendMessage(viewer, opened.conversationId, "encore")).ok, "sent after unblock");
  assert((await core.confirmFriendship(viewer, true, h.token)).status === "unavailable", "old QR accepted");
  const fresh = await core.rotateInvite(h.id, h.dogId);
  assert((await core.confirmFriendship(viewer, true, fresh.token)).status === "created", "new QR refused");
  assert((await messages.sendMessage(viewer, opened.conversationId, "merci")).ok, "reconnected thread still closed");
});

await check("unblock sweeps an active row left beside a block by a lost race", async () => {
  const h = await host();
  const viewer = await user("viewer");
  assert((await core.confirmFriendship(viewer, true, h.token)).status === "created", "fixture");
  await safety.blockUser(h.id, true, viewer);
  // The exact state a confirmation landing after the sever leaves behind.
  await q`UPDATE pawl_friendships SET state = 'active', removed_at = NULL, removed_by_user_id = NULL
          WHERE inviter_user_id = ${h.id}`;
  await safety.unblockUser(h.id, viewer);
  assert((await friendships(h.id, viewer))[0].state === "removed", "unblock revived the friendship");
});

await check("a confirmation already in flight cannot undo the inviter's removal", async () => {
  let removals = 0;
  const span = await confirmationMs();
  for (let r = 0; r < rounds; r++) {
    const h = await host();
    const viewer = await user("viewer");
    await core.confirmFriendship(viewer, true, h.token);
    const [{ id }] = await q`SELECT id FROM pawl_friendships WHERE inviter_user_id = ${h.id}`;
    // The viewer left on their own, so rescanning is allowed: every confirmation
    // below passes the early checks and reaches the INSERT.
    await core.removeFriendship(viewer, Number(id));
    const removal = sleep(Math.random() * span * 1.2).then(async () => {
      for (let i = 0; i < 6; i++) {
        if ((await core.removeFriendship(h.id, Number(id))).ok) return true;
        await sleep(span / 6);
      }
      return false;
    });
    const [removed] = await Promise.all([
      removal,
      ...Array.from({ length: 6 }, (_, i) => sleep((i * span) / 3).then(() => core.confirmFriendship(viewer, true, h.token))),
    ]);
    if (!removed) continue;
    removals++;
    const [row] = await friendships(h.id, viewer);
    assert(row.state === "removed", `round ${r}: a confirmation undid the inviter's removal`);
  }
  raceWasExercised(removals, rounds + 1, "the inviter's removal landed");
  return `${removals}/${rounds} removals landed among the confirmations`;
});

await check("both sides removing at once leaves one recorded removal", async () => {
  const h = await host();
  const viewer = await user("viewer");
  await core.confirmFriendship(viewer, true, h.token);
  const [{ id }] = await q`SELECT id FROM pawl_friendships WHERE inviter_user_id = ${h.id}`;
  const out = await Promise.all([core.removeFriendship(h.id, Number(id)), core.removeFriendship(viewer, Number(id))]);
  assert(out.filter((o) => o.ok).length === 1, JSON.stringify(out));
});

// ── Clean-up of this run's synthetic rows, then the verdict ─────────────────
await new Promise((r) => setTimeout(r, 500)); // writeAudit is fire-and-forget
const like = `%-${RUN}-%@${DOMAIN}`;
await q`DELETE FROM audit_log WHERE user_id IN (SELECT id FROM users WHERE email LIKE ${like})`;
await q`DELETE FROM conversations WHERE id IN (
  SELECT cp.conversation_id FROM conversation_participants cp JOIN users u ON u.id = cp.user_id WHERE u.email LIKE ${like})`;
await q`DELETE FROM dog_profiles WHERE user_id IN (SELECT id FROM users WHERE email LIKE ${like})`;
await q`DELETE FROM users WHERE email LIKE ${like}`;
const [{ left }] = await q`SELECT count(*)::int AS left FROM users WHERE email LIKE ${like}`;

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} pass, ${failed} fail; synthetic users left behind: ${left}`);
await stop(failed || left ? 1 : 0);
