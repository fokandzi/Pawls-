#!/usr/bin/env node
// Local Add a Pawl preview: the real Vite dev server and native handlers on an
// in-memory PGlite database. Database and provider variables are removed first,
// so it cannot reach Neon, Resend or PostHog. Data disappears on exit.
//
//   node scripts/hermetic-test/preview.mjs          http://localhost:3000
//
// Verification links print in this terminal (PAWLS_DEV_MAIL_LINKS). Seeded logins,
// password preview-password: lea@preview.example (owner of Moka) and
// paul@preview.example (existing unverified account).
//
//   PAWLS_PREVIEW_FAKE_RESEND=1 node scripts/hermetic-test/preview.mjs
// behaves like production mail: the login gate blocks unverified accounts. Nothing
// is sent: calls to the Resend URL are answered locally and the link is printed.
import { createRequire, registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const fakeResend = process.env.PAWLS_PREVIEW_FAKE_RESEND === "1"; // read first: the scrub below matches it
for (const key of Object.keys(process.env)) {
  if (/DATABASE|^PG|NEON|STRIPE|RESEND|UPLOADTHING|REVENUECAT|POSTHOG|VERCEL|MAIL_FROM|ATTRIBUTION/i.test(key)) delete process.env[key];
}
process.env.DATABASE_URL = "postgres://hermetic-sentinel.invalid:1/never";
process.env.NODE_ENV = "development";
process.env.PAWLS_DEV_MAIL_LINKS = "1";
if (fakeResend) {
  process.env.RESEND_API_KEY = "preview-only-not-a-key";
  process.env.PUBLIC_SITE_URL = "http://localhost:3000";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (!String(input).startsWith("https://api.resend.com/")) return realFetch(input, init);
    console.log(`[fake-resend] ${JSON.parse(init.body).text}`);
    return new Response(JSON.stringify({ id: "preview" }));
  };
}
globalThis.require = createRequire(import.meta.url);

const dbUrl = pathToFileURL(join(repo, "src", "db.ts")).href;
const testDbUrl = pathToFileURL(join(repo, "src", "test-support", "pglite-db.ts")).href;
registerHooks({
  resolve(specifier, context, next) {
    const candidates = [specifier];
    if ((specifier.startsWith(".") || specifier.startsWith("/")) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      candidates.push(`${specifier}.ts`, `${specifier}/index.ts`);
    }
    let lastErr;
    for (const c of candidates) {
      try {
        const r = next(c, context);
        return r.url === dbUrl ? { url: testDbUrl, shortCircuit: true } : r;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  },
  load(url, context, next) {
    const r = next(url, context);
    if (url.startsWith("file:") && /\.tsx?$/.test(url) && r.source) {
      const text = typeof r.source === "string" ? r.source : Buffer.from(r.source).toString("utf8");
      if (/import\.meta\.dir\b/.test(text)) return { ...r, source: text.replace(/import\.meta\.dir\b/g, "import.meta.dirname") };
    }
    return r;
  },
});

const { migrate, pgSql: q, insertUser } = await import(testDbUrl);
const { hashPassword } = await import(pathToFileURL(join(repo, "src", "lib", "auth", "hash.ts")).href);
await migrate();
await q`ALTER TABLE dog_profiles
  ADD COLUMN IF NOT EXISTS dog_name TEXT, ADD COLUMN IF NOT EXISTS breed TEXT,
  ADD COLUMN IF NOT EXISTS age INTEGER, ADD COLUMN IF NOT EXISTS size TEXT,
  ADD COLUMN IF NOT EXISTS energy_level TEXT, ADD COLUMN IF NOT EXISTS temperament TEXT,
  ADD COLUMN IF NOT EXISTS bio TEXT, ADD COLUMN IF NOT EXISTS photo_url TEXT,
  ADD COLUMN IF NOT EXISTS location TEXT, ADD COLUMN IF NOT EXISTS is_demo BOOLEAN DEFAULT false`;
const lea = await insertUser("lea@preview.example", {
  verified: true,
  name: "Léa",
  passwordHash: await hashPassword("preview-password"),
});
await insertUser("paul@preview.example", {
  name: "Paul",
  passwordHash: await hashPassword("preview-password"),
});
await q`INSERT INTO dog_profiles (user_id, dog_name, breed, age, size, energy_level, source, is_demo)
        VALUES (${lea}, 'Moka', 'Berger australien', 3, 'medium', 'high', 'user', false)`;

const { createServer } = await import(pathToFileURL(join(repo, "node_modules", "vite", "dist", "node", "index.js")).href);
const server = await createServer({
  root: repo,
  configLoader: "native",
  server: { host: "127.0.0.1", port: 3000, strictPort: true },
});
await server.listen();
console.log("Add a Pawl preview: http://localhost:3000/login (lea@preview.example / preview-password)");
