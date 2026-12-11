// The hermetic suites, shared by the Node runner and the Bun launcher.
export const DEFAULT_SUITES = [
  "src/lib/auth/security-hardening.test.ts",
  "src/lib/auth/mailer-allowlist.test.ts",
  "src/lib/launch-fixes.test.ts",
  "src/lib/match-ui.test.ts",
  "src/lib/seo-titles.test.ts",
  "src/lib/server-fn-auth.test.ts",
  "src/lib/add-a-pawl.test.ts",
  "src/lib/service-worker.test.ts",
  "src/lib/integration-target-guard.test.ts",
];

/** Suites that read .env or DATABASE_URL use the network database. */
export const usesNetworkDatabase = (source) => /["'`]\.env|DATABASE_URL/.test(source);
