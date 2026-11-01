// Preloaded by bun-run.mjs before any suite. The Bun counterpart of the guards in
// run.mjs, plus Bun's own network and process APIs. Every path is probed; if one is
// still open the process exits before a suite is imported.
//
// These are JavaScript-level guards, as in run.mjs. Use a network-less sandbox for an
// OS-level guarantee.
import { mock } from "bun:test";
import net from "node:net";
import dns from "node:dns";
import childProcess from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SENSITIVE = /DATABASE|^PG|NEON|STRIPE|RESEND|UPLOADTHING|REVENUECAT|POSTHOG|VERCEL|MAIL_FROM|ATTRIBUTION/i;
const leaked = Object.keys(process.env).filter((key) => SENSITIVE.test(key));
if (leaked.length) {
  console.error(`HERMETIC: refusing to run, credentials reached the process: ${leaked.join(", ")}`);
  process.exit(2);
}
process.env.DATABASE_URL = "postgres://hermetic-sentinel.invalid:1/never";

// A plain function, not an arrow: Bun.SQL and friends are called with `new`.
const blocked = (what: string) =>
  function () {
    throw new Error(`HERMETIC: ${what} blocked`);
  };
const replace = (owner: any, key: string, value: unknown) => {
  try {
    Object.defineProperty(owner, key, { value, configurable: true, writable: true });
  } catch {
    owner[key] = value;
  }
};

globalThis.fetch = (async (input: unknown) => {
  throw new Error(`HERMETIC: outbound fetch blocked (${String(input).split("?")[0]})`);
}) as unknown as typeof fetch;
replace(globalThis, "WebSocket", class {
  constructor() {
    throw new Error("HERMETIC: WebSocket blocked");
  }
});
net.Socket.prototype.connect = blocked("socket connect") as never;
net.connect = blocked("net.connect") as never;
net.createConnection = blocked("net.createConnection") as never;
dns.lookup = blocked("dns.lookup") as never;
dns.promises.lookup = (async () => blocked("dns.promises.lookup")()) as never;
for (const fn of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const) {
  (childProcess as any)[fn] = blocked(`child_process.${fn}`);
}
for (const key of ["connect", "listen", "udpSocket", "spawn", "spawnSync", "SQL", "sql", "$", "RedisClient", "redis", "S3Client", "s3"]) {
  if (key in Bun) replace(Bun, key, blocked(`Bun.${key}`));
}

const probes: Record<string, () => unknown> = {
  fetch: () => fetch("https://example.com"),
  "net.connect": () => net.connect(443, "example.com"),
  "socket.connect": () => new net.Socket().connect(443, "example.com"),
  "dns.lookup": () => dns.promises.lookup("example.com"),
  WebSocket: () => new WebSocket("wss://example.com"),
  "child_process.spawn": () => childProcess.spawn("curl", ["https://example.com"]),
  "Bun.connect": () => Bun.connect({ hostname: "example.com", port: 443, socket: { data() {} } }),
  "Bun.spawn": () => Bun.spawn(["curl", "https://example.com"]),
  "Bun.$": () => (Bun as any).$`curl https://example.com`,
  "Bun.SQL": () => new (Bun as any).SQL("postgres://example.com/x"),
  'import "bun" SQL': async () => new (await import("bun")).SQL("postgres://example.com/x"),
  'import "bun" connect': async () => (await import("bun")).connect({ hostname: "example.com", port: 443, socket: { data() {} } }),
};
for (const [name, probe] of Object.entries(probes)) {
  let refused = false;
  try {
    await probe();
  } catch (e) {
    refused = String((e as Error)?.message ?? e).includes("HERMETIC");
  }
  if (!refused) {
    console.error(`HERMETIC self-check failed: ${name} was not blocked`);
    process.exit(2);
  }
}
console.log(`bun network guard self-check: ${Object.keys(probes).length}/${Object.keys(probes).length} paths refused`);

// src/db.ts is the in-process PGlite database for every suite, whatever it mocks itself.
const testDb = await import(join(repo, "src", "test-support", "pglite-db.ts"));
mock.module(join(repo, "src", "db.ts"), () => ({ sql: testDb.sql }));
