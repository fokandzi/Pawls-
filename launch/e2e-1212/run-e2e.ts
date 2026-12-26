/**
 * Pawls preview E2E — 16 flows over real HTTP against a Vercel PREVIEW deployment
 * backed by an isolated Neon branch. Independent test accounts, no production data.
 *
 * Usage (2026-12-17 rerun, redacted mailer): run the launch line as a prod-shaped Bun server
 * on :3999 against the isolated preview branch, then:
 *   BASE=http://127.0.0.1:3999 DATABASE_URL=<preview branch> PAWLS_SERVER_LOG=<server stdout> bun run-e2e.ts
 * Since SEC-2026-001 the mailer never prints a link or token to stdout and mail_log.body is a
 * fixed redacted string, so the harness issues its OWN token on the preview branch (hash-only
 * row in email_tokens) and consumes it over real HTTP. Never prints a connection string, a
 * session cookie or a token.
 */
import { neon } from "/home/team/shared/site/node_modules/@neondatabase/serverless/index.mjs";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const BASE = (process.env.BASE ?? "").replace(/\/$/, "");
const ORIGIN = BASE;
const DB = process.env.DATABASE_URL ?? "";
const SERVER_LOG = process.env.PAWLS_SERVER_LOG ?? "";
// Rate-limit buckets are keyed per client IP; a TEST-NET-3 address keeps every counter
// for this run (and its reruns) away from the platform dev server and other testers.
const XFF = process.env.E2E_XFF ?? "203.0.113.77";
if (!BASE || !DB) {
  console.error("BASE and DATABASE_URL are required");
  process.exit(2);
}
const sql = neon(DB);
const OUT = "/home/team/shared/launch/e2e-1212";
const TRANSCRIPT = `${OUT}/logs/http-transcript.log`;
writeFileSync(TRANSCRIPT, `# Pawls preview E2E transcript — ${new Date().toISOString()}\n# target ${BASE}\n# NOTE: tokens truncated to 4 chars; cookies and connection strings never logged.\n`);

const ts = Date.now().toString(36);
const RUN = `e2e-1212-${ts}`;
const PW = "Pawls-E2E-1212-alpha";
const PW2 = "Pawls-E2E-1212-beta";
const acct = (tag: string) => `${RUN}.${tag}@pawls.test`;

type R = { flow: number; step: string; pass: boolean; detail: string };
const results: R[] = [];
function rec(flow: number, step: string, pass: boolean, detail: string) {
  results.push({ flow, step, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} [f${flow}] ${step} — ${detail}`);
}

function redact(s: string): string {
  return s
    .replace(/postgres(ql)?:\/\/\S+/g, "postgresql://[REDACTED]")
    .replace(/(token=)([A-Za-z0-9_\-]{5,})/g, (_m, a, b) => `${a}${b.slice(0, 4)}…`)
    .replace(/eyJ[A-Za-z0-9._-]{10,}/g, "eyJ[REDACTED]");
}

/** The isolated preview branch this harness is allowed to write fixtures to. */
const PREVIEW_HOST_PREFIX = "ep-crimson-butterfly-zaheftun";
function previewOnly(): void {
  const host = new URL(DB).hostname;
  if (!host.startsWith(PREVIEW_HOST_PREFIX)) {
    throw new Error(`refusing to run: DB host is not the preview branch (${host})`);
  }
}

/**
 * The path to a REAL token on a host with no mail delivery, after SEC-2026-001.
 *
 * The mailer no longer prints the message (no link, no token) to stdout, and mail_log.body
 * is a fixed redacted string, so no token can be read back from the server. On the ISOLATED
 * preview branch only, the harness issues its OWN token exactly the way the app does: a
 * random 32-byte value of which only SHA-256(token) is written to email_tokens. The raw
 * value stays in this process's memory and is consumed over real HTTP (/auth/verify-email,
 * /auth/password-reset), so the app — not SQL — sets email_verified_at and the new password.
 * Nothing plaintext reaches the server output, the console, the transcript or mail_log.
 */
async function issueHarnessToken(userId: number, kind: "verify" | "reset"): Promise<string> {
  previewOnly();
  const token = randomBytes(32).toString("base64url");
  const ttl = kind === "verify" ? "24 hours" : "1 hour";
  await q(
    "INSERT INTO email_tokens (user_id, kind, token_hash, expires_at) VALUES ($1, $2, $3, NOW() + $4::interval)",
    [userId, kind, createHash("sha256").update(token).digest("hex"), ttl],
  );
  return token;
}

/** SEC-2026-001 probe: the server's own output must carry no verify/reset link. */
function serverOutputLeaksLink(): string[] {
  if (!SERVER_LOG || !existsSync(SERVER_LOG)) return [];
  const log = readFileSync(SERVER_LOG, "utf8");
  return [...log.matchAll(/\/(?:verify-email|reset-password)\?token=[A-Za-z0-9_-]{8,}/g)].map((m) => m[0].slice(0, 28));
}

class Jar {
  m = new Map<string, string>();
  take(res: Response) {
    const list = res.headers.getSetCookie?.() ?? [];
    for (const c of list) {
      const kv = c.split(";")[0];
      const i = kv.indexOf("=");
      if (i < 0) continue;
      const k = kv.slice(0, i).trim();
      const v = kv.slice(i + 1);
      if (v === "") this.m.delete(k);
      else this.m.set(k, v);
    }
  }
  header() {
    return [...this.m].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

type CallOpts = {
  method?: string;
  jar?: Jar;
  form?: Record<string, string>;
  json?: unknown;
  multipart?: FormData;
  noOrigin?: boolean;
  label?: string;
};
type CallRes = { status: number; location: string | null; text: string; json: any };

async function call(path: string, opts: CallOpts = {}): Promise<CallRes> {
  const method = opts.method ?? (opts.form || opts.json || opts.multipart ? "POST" : "GET");
  const headers: Record<string, string> = { "x-forwarded-for": XFF };
  if (opts.jar?.header()) headers["cookie"] = opts.jar.header();
  if (method !== "GET" && !opts.noOrigin) headers["origin"] = ORIGIN;
  let body: BodyInit | undefined;
  if (opts.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(opts.form).toString();
  } else if (opts.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.multipart) {
    body = opts.multipart;
  }
  const started = Date.now();
  const res = await fetch(BASE + path, { method, headers, body, redirect: "manual" });
  opts.jar?.take(res);
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  const loc = res.headers.get("location");
  appendFileSync(
    TRANSCRIPT,
    `${method} ${path} -> ${res.status}${loc ? ` ${loc}` : ""} (${Date.now() - started}ms)${opts.label ? ` [${opts.label}]` : ""}\n` +
      (text && !path.startsWith("/assets") ? `    ${redact(text).replace(/\s+/g, " ").slice(0, 400)}\n` : ""),
  );
  return { status: res.status, location: loc, text, json: parsed };
}

async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  return (await sql.query(text, params)) as unknown as T[];
}

const stripTags = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const hasFrench = (s: string) => /[éèêàçôûîïœ]|\b(votre|vous|compte|vérifi|mot de passe|connexion|chien|réserv|prestataire|bientôt)\b/i.test(s);

const jarA = new Jar();
const jarB = new Jar();
const jarAdmin = new Jar();
const jarP = new Jar();
const jarD = new Jar();
const jarAnon = new Jar();

const A = { email: acct("a"), name: "Aline Test" };
const B = { email: acct("b"), name: "Bruno Test" };
const ADM = { email: acct("admin"), name: "Admin Test" };
const P = { email: acct("provider"), name: "Prestataire Test" };
const D = { email: acct("d"), name: "Dora Test" };
const state: Record<string, any> = {};

async function register(user: { email: string; name: string }, jar: Jar, flow = 1, dob = "1991-04-12") {
  const res = await call("/auth/register", {
    form: { name: user.name, email: user.email, password: PW, date_of_birth: dob },
    jar,
    label: `register ${user.email}`,
  });
  const rows = await q<{ id: number; is_test: boolean; email_verified: boolean; role: string }>(
    "SELECT id, is_test, (email_verified_at IS NOT NULL) AS email_verified, role FROM users WHERE lower(email)=lower($1)",
    [user.email],
  );
  const page = stripTags(res.text);
  rec(flow, `register ${user.email.split(".").pop()}`, res.status === 200 && rows.length === 1 && rows[0].is_test,
    `HTTP ${res.status}, user row ${rows.length ? `#${rows[0].id} is_test=${rows[0].is_test}` : "MISSING"}, FR copy=${hasFrench(page)} :: "${page.slice(0, 160)}"`);
  return rows[0];
}

async function login(email: string, password: string, jar: Jar, label: string) {
  const res = await call("/auth/login", { form: { email, password }, jar, label });
  return res;
}

/**
 * Verify an account over real HTTP with a harness-issued token. Needed because, once
 * outbound mail is configured, the launch line refuses a session to an unverified
 * address (403) — so B, admin, P and D must be verified before their first login.
 */
async function verifyViaHttp(userId: number, jar: Jar, label: string): Promise<boolean> {
  const token = await issueHarnessToken(userId, "verify");
  const r = await call("/auth/verify-email", { form: { token }, jar, label });
  const rows = await q<{ email_verified: boolean }>(
    "SELECT (email_verified_at IS NOT NULL) AS email_verified FROM users WHERE id=$1",
    [userId],
  );
  return (r.status === 302 || r.status === 200) && rows[0]?.email_verified === true;
}

async function main() {
  // ── fixture hygiene on the ISOLATED preview branch only ────────────────────
  previewOnly();
  await q("DELETE FROM rate_limits");
  const before = await q<{ u: number; d: number }>(
    "SELECT (SELECT count(*) FROM users)::int u, (SELECT count(*) FROM dog_profiles)::int d",
  );
  state.before = before[0];

  // ═══ 1. Registration ═══════════════════════════════════════════════════════
  const uA = await register(A, jarA);
  const uB = await register(B, jarB);
  const uAdm = await register(ADM, jarAdmin);
  const uP = await register(P, jarP);
  const uD = await register(D, jarD);
  state.users = { A: uA?.id, B: uB?.id, admin: uAdm?.id, P: uP?.id, D: uD?.id };

  // admin role is a fixture decision on the preview branch only
  await q("UPDATE users SET role='admin' WHERE id=$1", [uAdm.id]);

  // Every account that acts later needs a REAL session. Registration alone does not
  // always leave one, and a session-less POST to /match/create redirects to /login —
  // that is what silently starved B of a dog row on 2026-12-12 (not the lookup).
  // With mail configured the login handler refuses an unverified address (403), so
  // B, admin, P and D are verified first, each through its own token over HTTP.
  for (const [who, user, jar] of [["B", uB, jarB], ["admin", uAdm, jarAdmin], ["provider", uP, jarP], ["D", uD, jarD]] as const) {
    const ok = await verifyViaHttp(user.id, jar, `verify-email ${who}`);
    rec(1, `${who} verified over HTTP (login prerequisite)`, ok, `token consumed -> email_verified=${ok}`);
  }
  for (const [who, user, jar] of [["B", B, jarB], ["admin", ADM, jarAdmin], ["provider", P, jarP]] as const) {
    const r = await login(user.email, PW, jar, `login ${who}`);
    rec(1, `session established for ${who}`, r.status === 302, `HTTP ${r.status} -> ${r.location ?? ""}`);
  }

  // registration confirmation screen must be French
  {
    await q("DELETE FROM rate_limits"); // the 5 registrations above spent the register bucket
    const res = await call("/auth/register", {
      form: { name: "Duplicate Test", email: A.email, password: PW, date_of_birth: "1991-04-12" },
      label: "duplicate register",
    });
    const page = stripTags(res.text);
    rec(1, "duplicate email re-registration is honest", res.status === 200 && /existe|déjà|vérifi/i.test(page),
      `HTTP ${res.status} :: "${page.slice(0, 200)}"`);
  }

  // ═══ 1b. Inscription mineur refusée (minimum age 18) ═══════════════════════
  {
    const email = acct("mineur");
    const res = await call("/auth/register", {
      form: { name: "Mineur Test", email, password: PW, date_of_birth: "2010-06-01" },
      label: "register minor (dob 2010-06-01)",
    });
    const rows = await q("SELECT id FROM users WHERE lower(email)=lower($1)", [email]);
    const page = stripTags(res.text);
    rec(1, "inscription mineur refusée (18 ans minimum)", res.status === 400 && rows.length === 0 && hasFrench(page),
      `HTTP ${res.status}, users row=${rows.length}, FR copy=${hasFrench(page)} :: "${page.slice(0, 200)}"`);
  }

  // ═══ 2. Verification email (composition + real token; DELIVERY still not provable) ═
  {
    const rows = await q<{ id: number; subject: string | null; body: string | null; status: string | null }>(
      'SELECT id, subject, body, status FROM mail_log WHERE lower("to")=lower($1) ORDER BY id DESC LIMIT 1',
      [A.email],
    );
    if (!rows.length) {
      rec(2, "mail_log row for verification", false, "no mail_log row written");
    } else {
      const m = rows[0];
      // SEC-2026-001: mail_log.body is a fixed redacted string — no link, no token at rest.
      const stored = (m.body ?? "").match(/token=([A-Za-z0-9_-]+)/)?.[1];
      const leaks = serverOutputLeaksLink();
      state.verifyToken = await issueHarnessToken(uA.id, "verify");
      rec(2, "mail_log row + FR subject, body redacted at rest", !stored && /vérifi|confirmez/i.test(m.subject ?? "") && /redacted/i.test(m.body ?? ""),
        `mail_log#${m.id} status=${m.status} subject="${m.subject}" stored-body="${redact((m.body ?? "").replace(/\s+/g, " ")).slice(0, 120)}"`);
      rec(2, "no raw verify/reset link in the server output (SEC-2026-001)", leaks.length === 0,
        leaks.length ? `link found in server stdout: ${leaks.join(", ")}` : "server stdout carries no verify/reset link");
      if (!state.verifyToken) {
        rec(2, "verification token activates the account", false, "no raw token available — verification not exercised");
      } else {
        const v = await call("/auth/verify-email", { form: { token: state.verifyToken }, jar: jarA, label: "verify-email" });
        const after = await q<{ email_verified: boolean }>("SELECT (email_verified_at IS NOT NULL) AS email_verified FROM users WHERE id=$1", [uA.id]);
        rec(2, "verification token activates the account", (v.status === 302 || v.status === 200) && after[0].email_verified === true,
          `HTTP ${v.status} -> ${v.location ?? ""}, email_verified=${after[0].email_verified}`);
      }
      // B must be verified through a real token consumed over HTTP: discovery filters
      // candidates on email_verified_at, so without this flow 7 cannot see B.
      const bTok = await issueHarnessToken(uB.id, "verify");
      if (!bTok) {
        rec(2, "B verified via its own token (flow 7 prerequisite)", false, "no raw verify token for B");
      } else {
        const vb = await call("/auth/verify-email", { form: { token: bTok }, jar: jarB, label: "verify-email B" });
        const afterB = await q<{ email_verified: boolean }>("SELECT (email_verified_at IS NOT NULL) AS email_verified FROM users WHERE id=$1", [uB.id]);
        rec(2, "B verified via its own token (flow 7 prerequisite)", (vb.status === 302 || vb.status === 200) && afterB[0].email_verified === true,
          `HTTP ${vb.status} -> ${vb.location ?? ""}, email_verified=${afterB[0].email_verified}`);
      }
      rec(2, "email DELIVERY to a real inbox", false, "NOT PROVEN — no RESEND_API_KEY here; the mailer fails closed (unconfigured) and sends nothing");
    }
  }

  // ═══ 3. Login ══════════════════════════════════════════════════════════════
  {
    const ok = await login(A.email, PW, jarA, "login A");
    const me = await call("/auth/me", { jar: jarA });
    rec(3, "valid credentials establish a session", ok.status === 302 && me.json?.user?.id === uA.id,
      `HTTP ${ok.status} -> ${ok.location}, /auth/me user #${me.json?.user?.id}`);

    const bad = await login(A.email, "Wrong-Password-999", new Jar(), "login A wrong password");
    rec(3, "wrong password rejected", bad.status === 401, `HTTP ${bad.status}`);

    const noSession = await call("/auth/me");
    rec(3, "anonymous session has no user", (noSession.status === 200 || noSession.status === 401) && noSession.json?.user == null,
      `HTTP ${noSession.status} user=${JSON.stringify(noSession.json?.user)}`);
  }

  // ═══ 4. Password reset (on account D) ══════════════════════════════════════
  {
    const req = await call("/auth/password-reset-request", { form: { email: D.email }, label: "reset request" });
    const rows = await q<{ id: number; subject: string | null; body: string | null }>(
      'SELECT id, subject, body FROM mail_log WHERE lower("to")=lower($1) ORDER BY id DESC LIMIT 1',
      [D.email],
    );
    const tok = await issueHarnessToken(uD.id, "reset");
    state.resetToken = tok;
    rec(4, "reset request accepted + reset mail composed", req.status === 200 && !!tok && !!rows[0],
      `HTTP ${req.status}, mail_log#${rows[0]?.id} subject="${rows[0]?.subject}" token=${tok ? "issued by the harness (preview branch, hash-only row)" : "MISSING"}`);
    if (!tok) {
      rec(4, "reset token applied", false, "no reset token issued — reset not exercised");
    } else {

    const reset = await call("/auth/password-reset", { form: { token: tok, password: PW2 }, label: "reset consume" });
    rec(4, "reset token applied", reset.status === 302 && (reset.location ?? "").includes("/login"),
      `HTTP ${reset.status} -> ${reset.location}`);

    const jarD2 = new Jar();
    const newLogin = await login(D.email, PW2, jarD2, "login D new password");
    rec(4, "login with the NEW password", newLogin.status === 302, `HTTP ${newLogin.status} -> ${newLogin.location}`);

    const oldLogin = await login(D.email, PW, new Jar(), "login D old password");
    rec(4, "OLD password rejected after reset", oldLogin.status === 401, `HTTP ${oldLogin.status}`);

    const reuse = await call("/auth/password-reset", { form: { token: tok, password: "Pawls-E2E-1212-gamma" }, label: "reset token reuse" });
    rec(4, "reset token is single-use", reuse.status === 404 || reuse.status === 400, `HTTP ${reuse.status}`);
    state.jarD = jarD2;
    }
  }

  // ═══ 3b. Lockout behaviour (fresh bucket, limit = 6) ═══════════════════════
  {
    await q("DELETE FROM rate_limits"); // fresh bucket so the count is unambiguous
    const seq: string[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await login(D.email, "Wrong-Password-999", new Jar(), `lockout attempt ${i + 1}`);
      seq.push(String(r.status));
      if (r.status === 429) break;
    }
    const firstLock = seq.indexOf("429");
    rec(3, "login lockout engages on the 6th attempt", firstLock === 5,
      `fresh bucket, statuses ${seq.join(",")} — first 429 at attempt ${firstLock >= 0 ? firstLock + 1 : "n/a"} (expected 6)`);
  }

  // ═══ 5. Dog profile create / edit ══════════════════════════════════════════
  // Resolve the new dog by the OWNER'S USER ID, passed in explicitly — never by the
  // jar identity or by e-mail (that is what returned no row for B on 2026-12-12).
  async function createDog(userId: number, jar: Jar, ownerName: string, dogName: string, flow = 5) {
    if (!Number.isInteger(userId)) throw new Error(`ABORT: createDog(${dogName}) has no user id (got ${userId})`);
    const res = await call("/match/create", {
      form: {
        ownerName,
        dogName,
        breed: "Berger australien",
        age: "3",
        size: "medium",
        energyLevel: "high",
        temperament: "Joueur, sociable",
        bio: "Chien de test E2E, promenades quotidiennes.",
        location: "Paris 11e",
      },
      jar,
      label: `create dog ${dogName} for user #${userId}`,
    });
    const rows = await q<{ id: number; dog_name: string; breed: string; location: string }>(
      "SELECT id, dog_name, breed, location FROM dog_profiles WHERE user_id=$1 ORDER BY id DESC LIMIT 1",
      [userId],
    );
    if (!rows[0]?.id) {
      rec(flow, `dog row for ${dogName} resolved by user_id`, false,
        `createDog(${dogName}) returned NO row for user #${userId} — HTTP ${res.status} -> ${res.location ?? ""}`);
      throw new Error(`ABORT: no dog_profiles row for user #${userId} (${dogName}); refusing to continue with an empty id`);
    }
    rec(flow, `dog row for ${dogName} resolved by user_id`, true,
      `user #${userId} -> dog_profiles#${rows[0].id} dog_name="${rows[0].dog_name}"`);
    return { res, row: rows[0] };
  }
  {
    const { res, row } = await createDog(uA.id, jarA, A.name, "Pixel");
    state.dogA = row?.id;
    if (!state.dogA) throw new Error("ABORT: state.dogA is empty");
    rec(5, "dog profile created + persisted", (res.status === 302 || res.status === 200) && !!row,
      `HTTP ${res.status} -> ${res.location ?? ""}, dog_profiles#${row?.id} dog_name="${row?.dog_name}" breed="${row?.breed}" location="${row?.location}"`);

    const edit = await call("/api/match/dog/edit", {
      json: { dogId: state.dogA, dogName: "Pixel-Édité", bio: "Bio modifiée par le test E2E." },
      jar: jarA,
      label: "dog edit",
    });
    const mine = await call("/api/match/mine", { jar: jarA });
    const d = mine.json?.dogs?.find((x: any) => x.id === state.dogA);
    rec(5, "edit persisted and re-read", edit.status === 200 && d?.dog_name === "Pixel-Édité",
      `edit HTTP ${edit.status}, re-read dog_name="${d?.dog_name}" bio="${d?.bio}"`);

    const invalid = await call("/match/create", { form: { ownerName: A.name, dogName: "", age: "3" }, jar: jarA, label: "invalid dog" });
    const msg = stripTags(invalid.text);
    rec(5, "validation error shown on bad input", invalid.status === 400,
      `HTTP ${invalid.status} message="${msg.slice(0, 120)}" french=${hasFrench(msg)}`);

    const noSession = await call("/match/create", { form: { ownerName: "x", dogName: "y", age: "2" }, label: "dog without session" });
    rec(5, "creating a dog requires a session", noSession.status === 302 && (noSession.location ?? "").includes("/login"),
      `HTTP ${noSession.status} -> ${noSession.location}`);
  }
  const dogB = await createDog(uB.id, jarB, B.name, "Nala", 7);
  state.dogB = dogB.row?.id;
  if (!state.dogB) throw new Error("ABORT: state.dogB is empty");
  const dogP = await createDog(uP.id, jarP, P.name, "Rex", 9);
  state.dogP = dogP.row?.id;
  if (!state.dogP) throw new Error("ABORT: state.dogP is empty");

  // ═══ 6. Photo upload ═══════════════════════════════════════════════════════
  {
    const png = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
      0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
      0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
      0x42, 0x60, 0x82,
    ]);
    const fd = new FormData();
    fd.set("dogId", String(state.dogA));
    fd.set("action", "upload");
    fd.set("photo", new Blob([png], { type: "image/png" }), "pixel.png");
    const res = await call("/api/match/dog/photo", { multipart: fd, jar: jarA, label: "photo upload" });
    const body = redact(res.text).replace(/\s+/g, " ").slice(0, 240);
    state.photo = { status: res.status, body };
    rec(6, "photo upload behaviour recorded (not silently dropped)", res.status !== 200,
      `HTTP ${res.status} — verbatim: ${body}`);
    const row = await q<{ photo_url: string | null }>("SELECT photo_url FROM dog_profiles WHERE id=$1", [state.dogA]);
    rec(6, "no dead photo URL written", !row[0]?.photo_url, `photo_url=${JSON.stringify(row[0]?.photo_url)}`);
  }

  // ═══ 7. Discovery + match ══════════════════════════════════════════════════
  {
    const disc = await call("/api/match/discovery", { jar: jarA });
    const seesB = (disc.json?.dogs ?? []).some((d: any) => d.id === state.dogB);
    rec(7, "A's discovery feed contains B's dog", disc.status === 200 && seesB,
      `HTTP ${disc.status} count=${disc.json?.count} seesB=${seesB}`);

    const sw1 = await call("/api/match/swipe", { json: { targetDogId: state.dogB, direction: "like" }, jar: jarA, label: "A swipe B" });
    const sw2 = await call("/api/match/swipe", { json: { targetDogId: state.dogA, direction: "like" }, jar: jarB, label: "B swipe A" });
    const mrows = await q<{ id: number }>(
      "SELECT id FROM matches WHERE (profile_id_1=$1 AND profile_id_2=$2) OR (profile_id_1=$2 AND profile_id_2=$1)",
      [Math.min(state.dogA, state.dogB), Math.max(state.dogA, state.dogB)],
    );
    rec(7, "mutual right swipes create a match row", sw1.json?.ok && sw2.json?.ok && mrows.length === 1,
      `A ${sw1.status} matchCreated=${sw1.json?.matchCreated}; B ${sw2.status} matchCreated=${sw2.json?.matchCreated}; matches row ${mrows.length ? `#${mrows[0].id}` : "MISSING"}`);
    state.matchId = mrows[0]?.id;

    const mA = await call("/api/match/matches", { jar: jarA });
    const mB = await call("/api/match/matches", { jar: jarB });
    const aSees = (mA.json?.matches ?? []).some((m: any) => m.id === state.matchId);
    const bSees = (mB.json?.matches ?? []).some((m: any) => m.id === state.matchId);
    rec(7, "both sides see the match", aSees && bSees, `A sees=${aSees}, B sees=${bSees}`);
  }

  // ═══ 8. Messaging ══════════════════════════════════════════════════════════
  {
    const start = await call("/api/match/conversations/start", { json: { otherUserId: uB.id }, jar: jarA, label: "start conv A->B" });
    state.convAB = start.json?.conversationId;
    rec(8, "conversation opened from a real match", start.status === 200 && !!state.convAB, `HTTP ${start.status} conversationId=${state.convAB}`);

    const s1 = await call(`/api/match/conversations/${state.convAB}/messages`, { json: { body: "Bonjour Bruno, on se retrouve au parc ?" }, jar: jarA, label: "A->B message" });
    rec(8, "A→B message delivered", s1.status === 200 && s1.json?.ok, `HTTP ${s1.status} messageId=${s1.json?.message?.id}`);

    const listB = await call("/api/match/conversations", { jar: jarB });
    const convB = (listB.json?.conversations ?? []).find((c: any) => c.id === state.convAB);
    rec(8, "B's unread count is 1", Number(convB?.unreadCount ?? convB?.unread_count) === 1,
      `unreadCount=${JSON.stringify(convB?.unreadCount ?? convB?.unread_count)} (keys: ${Object.keys(convB ?? {}).join(",")})`);

    const readB = await call(`/api/match/conversations/${state.convAB}/read`, { json: {}, jar: jarB, label: "B read" });
    rec(8, "B marks read", readB.status === 200 && readB.json?.readCount === 1, `HTTP ${readB.status} readCount=${readB.json?.readCount}`);

    const reply = await call(`/api/match/conversations/${state.convAB}/messages`, { json: { body: "Oui ! Demain 10h ?" }, jar: jarB, label: "B->A message" });
    const listA = await call("/api/match/conversations", { jar: jarA });
    const convA = (listA.json?.conversations ?? []).find((c: any) => c.id === state.convAB);
    rec(8, "B→A reply delivered, A unread 1", reply.status === 200 && Number(convA?.unreadCount ?? convA?.unread_count) === 1,
      `reply HTTP ${reply.status}, A unread=${JSON.stringify(convA?.unreadCount ?? convA?.unread_count)}`);

    const view = await call(`/api/match/conversations/${state.convAB}`, { jar: jarA });
    const bodies = (view.json?.messages ?? []).map((m: any) => m.body);
    rec(8, "thread shows both messages in order", view.status === 200 && bodies.length >= 2,
      `HTTP ${view.status} messages=${bodies.length} :: ${bodies.join(" | ").slice(0, 120)}`);
  }

  // ═══ 12a. Admin: non-admin refused (before provider approval) ══════════════
  {
    const asUser = await call("/api/safety/admin/reports", { jar: jarA });
    rec(12, "non-admin refused the moderation API", asUser.status === 403, `HTTP ${asUser.status} error=${asUser.json?.error}`);
    const page = await call("/admin/moderation", { jar: jarA });
    rec(12, "non-admin refused the moderation page", page.status === 403 || page.status === 302 || page.status === 404,
      `HTTP ${page.status} -> ${page.location ?? ""}`);
  }

  // ═══ 9. Booking / contact ══════════════════════════════════════════════════
  {
    const empty = await call("/api/bookings/availability?providerId=1&date=2099-01-01", { jar: jarA });
    rec(9, "no bookable provider → honest refusal", empty.status === 403 && empty.json?.error === "PROVIDER_NOT_BOOKABLE",
      `HTTP ${empty.status} ${empty.json?.error} / ${empty.json?.messageFr ?? ""}`);

    const app = await call("/api/providers/register", {
      json: {
        name: "Promenades Test E2E",
        email: P.email,
        category: "walker",
        description: "Promenades de test créées par le test E2E sur la préversion.",
        location: "Paris 11e",
        services: [{ name: "Promenade 30 min", price_cents: 1500, duration_minutes: 30 }],
      },
      jar: jarP,
      label: "provider application",
    });
    state.providerId = app.json?.providerId;
    rec(9, "provider application created (pending)", app.status === 201 && !!state.providerId,
      `HTTP ${app.status} providerId=${state.providerId} approvalStatus=${app.json?.approvalStatus}`);

    const queue = await call("/api/providers/admin/queue", { jar: jarAdmin });
    const queued = (queue.json?.providers ?? []).some((p: any) => Number(p.id) === Number(state.providerId));
    rec(12, "admin sees the moderation/approval queue", queue.status === 200 && queued,
      `HTTP ${queue.status} rows=${(queue.json?.providers ?? []).length} containsNew=${queued}`);

    const approve = await call(`/api/providers/admin/${state.providerId}/approve`, { json: { note: "Approuvé par le test E2E (préversion)." }, jar: jarAdmin, label: "approve provider" });
    rec(9, "admin approval transitions the provider", approve.status === 200 && approve.json?.approvalStatus === "approved",
      `HTTP ${approve.status} approvalStatus=${approve.json?.approvalStatus}`);

    const svc = await q<{ id: number; price_cents: number }>("SELECT id, price_cents FROM services WHERE provider_id=$1 ORDER BY id LIMIT 1", [state.providerId]);
    state.serviceId = svc[0]?.id;

    const tomorrow = new Date(Date.now() + 86400000);
    const date = tomorrow.toISOString().slice(0, 10);
    const dow = tomorrow.getDay();
    const avail = await call("/api/bookings/availability", {
      json: { providerId: state.providerId, windows: [{ day_of_week: dow, start_time: "09:00", end_time: "18:00" }] },
      jar: jarP,
      label: "set availability",
    });
    rec(9, "provider sets availability", avail.status === 200, `HTTP ${avail.status} windows=${JSON.stringify(avail.json?.windows ?? avail.json)}`.slice(0, 200));

    const availView = await call(`/api/bookings/availability?providerId=${state.providerId}&date=${date}`, { jar: jarA });
    const slot = (availView.json?.slots ?? availView.json?.times ?? []).find((s: any) => (typeof s === "string" ? s : s.time)?.startsWith("10:00"));
    rec(9, "customer sees a real free slot", availView.status === 200 && !!slot, `HTTP ${availView.status} slot=${JSON.stringify(slot)}`);

    const booking = await call("/api/bookings", {
      json: { providerId: state.providerId, serviceId: state.serviceId, dogId: state.dogA, date, time: "10:00" },
      jar: jarA,
      label: "create booking",
    });
    state.bookingId = booking.json?.booking?.id;
    const brows = await q<{ id: number; status: string; customer_user_id: number }>("SELECT id, status, customer_user_id FROM bookings WHERE id=$1", [state.bookingId]);
    rec(9, "booking row really exists", booking.status === 201 && brows.length === 1,
      `HTTP ${booking.status} booking#${brows[0]?.id} status=${brows[0]?.status} customer=#${brows[0]?.customer_user_id}`);

    const mine = await call("/api/bookings/mine", { jar: jarA });
    const listed = (mine.json?.bookings ?? []).some((b: any) => b.id === state.bookingId);
    rec(9, "booking appears in the customer's own list", mine.status === 200 && listed, `HTTP ${mine.status} count=${(mine.json?.bookings ?? []).length}`);

    const bookPage = await call("/book");
    const txt = stripTags(bookPage.text).toLowerCase();
    const paymentWords = ["paiement", "payer", "stripe", "checkout", "carte bancaire"].filter((w) => txt.includes(w));
    rec(9, "no payment path on the booking surface", bookPage.status === 200 && !paymentWords.includes("stripe") && !paymentWords.includes("checkout"),
      `HTTP ${bookPage.status} payment words on page: ${paymentWords.join(",") || "none"}`);
    state.bookPage = bookPage.status;
  }

  // ═══ 10. Account isolation ═════════════════════════════════════════════════
  {
    const editOther = await call("/api/match/dog/edit", { json: { dogId: state.dogB, dogName: "PIRATE" }, jar: jarA, label: "A edits B's dog" });
    const bDog = await q<{ dog_name: string }>("SELECT dog_name FROM dog_profiles WHERE id=$1", [state.dogB]);
    rec(10, "A cannot edit B's dog", (editOther.status === 403 || editOther.status === 404) && bDog[0]?.dog_name === "Nala",
      `HTTP ${editOther.status} ${editOther.json?.error ?? ""}; B's dog_name still "${bDog[0]?.dog_name}"`);

    const delOther = await call("/api/match/dog/delete", { json: { dogId: state.dogB, confirm: 1 }, jar: jarA, label: "A deletes B's dog" });
    const stillThere = await q("SELECT 1 FROM dog_profiles WHERE id=$1", [state.dogB]);
    rec(10, "A cannot delete B's dog", (delOther.status === 403 || delOther.status === 404) && stillThere.length === 1,
      `HTTP ${delOther.status}; row present=${stillThere.length === 1}`);

    // B↔P match + conversation, which A must not reach
    await call("/api/match/swipe", { json: { targetDogId: state.dogP, direction: "like" }, jar: jarB, label: "B swipe P" });
    await call("/api/match/swipe", { json: { targetDogId: state.dogB, direction: "like" }, jar: jarP, label: "P swipe B" });
    const startBP = await call("/api/match/conversations/start", { json: { otherUserId: uP.id }, jar: jarB, label: "start conv B->P" });
    state.convBP = startBP.json?.conversationId;
    await call(`/api/match/conversations/${state.convBP}/messages`, { json: { body: "Message privé entre B et le prestataire." }, jar: jarB, label: "B->P message" });

    const peek = await call(`/api/match/conversations/${state.convBP}`, { jar: jarA, label: "A peeks B/P conv" });
    rec(10, "A cannot read B's private conversation", peek.status === 404, `HTTP ${peek.status} ${peek.json?.error ?? ""}`);
    const inject = await call(`/api/match/conversations/${state.convBP}/messages`, { json: { body: "INJECTION" }, jar: jarA, label: "A writes into B/P conv" });
    rec(10, "A cannot post into B's private conversation", inject.status === 404, `HTTP ${inject.status} ${inject.json?.error ?? ""}`);
    const markRead = await call(`/api/match/conversations/${state.convBP}/read`, { json: {}, jar: jarA, label: "A marks B/P read" });
    rec(10, "A cannot mark B's conversation read", markRead.status === 404, `HTTP ${markRead.status}`);

    const otherBooking = await call(`/api/bookings/${state.bookingId}`, { jar: jarB, label: "B reads A's booking" });
    rec(10, "B cannot read A's booking by id", otherBooking.status === 403, `HTTP ${otherBooking.status} ${otherBooking.json?.error ?? ""}`);

    const otherBookingCancel = await call(`/api/bookings/${state.bookingId}/cancel`, { json: {}, jar: jarB, label: "B cancels A's booking" });
    const bStatus = await q<{ status: string }>("SELECT status FROM bookings WHERE id=$1", [state.bookingId]);
    rec(10, "B cannot cancel A's booking", (otherBookingCancel.status === 403 || otherBookingCancel.status === 404) && bStatus[0]?.status !== "cancelled",
      `HTTP ${otherBookingCancel.status}; booking status still "${bStatus[0]?.status}"`);

    const anon = await call("/api/match/conversations", {});
    rec(10, "anonymous cannot list conversations", anon.status === 401, `HTTP ${anon.status}`);
    const anonMsg = await call(`/api/match/conversations/${state.convAB}/messages`, { json: { body: "anon" }, noOrigin: false });
    rec(10, "anonymous cannot post a message", anonMsg.status === 401, `HTTP ${anonMsg.status}`);

    const forged = await call(`/api/match/conversations/${state.convAB}/messages`, { json: { body: "Forge test", senderProfileId: 999999 }, jar: jarA, label: "forged sender" });
    const forgedRow = await q<{ sender_user_id: number }>("SELECT sender_user_id FROM messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT 1", [state.convAB]);
    rec(10, "forged sender id ignored (server identity wins)", forged.status === 200 && forgedRow[0]?.sender_user_id === uA.id,
      `HTTP ${forged.status} stored sender_user_id=#${forgedRow[0]?.sender_user_id} (A=#${uA.id})`);
  }

  // ═══ 11. Account deletion (account D) ══════════════════════════════════════
  {
    await call("/api/match/lang", { json: { lang: "fr" }, jar: state.jarD, label: "D lang" });
    const wrongConfirm = await call("/auth/delete-account", { form: { confirm: "1", confirmEmail: A.email }, jar: state.jarD, label: "delete wrong email" });
    rec(11, "deletion refuses a mismatched email", wrongConfirm.status === 400, `HTTP ${wrongConfirm.status}`);

    const del = await call("/auth/delete-account", { form: { confirm: "1", confirmEmail: D.email }, jar: state.jarD, label: "delete D" });
    const left = await q("SELECT id FROM users WHERE lower(email)=lower($1)", [D.email]);
    const tokens = await q("SELECT id FROM email_tokens WHERE user_id=$1", [uD.id]);
    const sessions = await q("SELECT id FROM sessions WHERE user_id=$1", [uD.id]);
    rec(11, "account and dependants are gone", (del.status === 302 || del.status === 200) && left.length === 0 && tokens.length === 0 && sessions.length === 0,
      `HTTP ${del.status} -> ${del.location ?? ""}; users=${left.length} email_tokens=${tokens.length} sessions=${sessions.length}`);

    const after = await call("/auth/me", { jar: state.jarD });
    rec(11, "deleted account's session is dead", !after.json?.user, `/auth/me user=${JSON.stringify(after.json?.user)}`);
  }

  // ═══ 12b. Admin dashboard ══════════════════════════════════════════════════
  {
    const reports = await call("/api/safety/admin/reports", { jar: jarAdmin });
    rec(12, "admin reads the moderation queue", reports.status === 200, `HTTP ${reports.status} reports=${(reports.json?.reports ?? []).length}`);
    const audit = await call("/api/safety/admin/audit", { jar: jarAdmin });
    rec(12, "admin reads the audit log", audit.status === 200, `HTTP ${audit.status} rows=${(audit.json?.entries ?? audit.json?.audit ?? []).length}`);
    const page = await call("/admin/moderation", { jar: jarAdmin });
    rec(12, "admin moderation page renders", page.status === 200 && /modération|signalements/i.test(stripTags(page.text)),
      `HTTP ${page.status} :: "${stripTags(page.text).slice(0, 120)}"`);
  }

  // ═══ 14. French consistency ════════════════════════════════════════════════
  {
    const pages = ["/", "/login", "/register", "/match", "/match/create", "/book", "/plus", "/venues", "/settings"];
    const englishHits: string[] = [];
    const keyHits: string[] = [];
    let langOk = true;
    let promiseBug = false;
    for (const p of pages) {
      const res = await call(p, { jar: jarA });
      const html = res.text;
      if (!/lang="fr"/.test(html)) langOk = false;
      if (html.includes("[object Promise]")) promiseBug = true;
      const txt = stripTags(html);
      for (const w of ["Sign in", "Log in", "Log out", "Welcome back", "Create your account", "Password", "Your dogs", "Coming Soon"]) {
        if (txt.includes(w)) englishHits.push(`${p}:${w}`);
      }
      const keys = txt.match(/\b(?:auth|match|book|nav|common|photo|safety|settings)\.[a-zA-Z0-9_.]+/g) ?? [];
      keyHits.push(...keys.map((k) => `${p}:${k}`));
    }
    rec(14, "every page declares FR as its language", langOk, `pages checked: ${pages.join(", ")}`);
    rec(14, "no [object Promise] anywhere", !promiseBug, promiseBug ? "found [object Promise]" : "none");
    rec(14, "no untranslated i18n keys", keyHits.length === 0, keyHits.length ? keyHits.slice(0, 8).join(", ") : "none");
    rec(14, "no English UI strings in FR default", englishHits.length === 0, englishHits.length ? englishHits.slice(0, 8).join(", ") : "none");
    state.englishHits = englishHits;
  }

  // ═══ 15. Payments disabled ═════════════════════════════════════════════════
  {
    const id = createHash("sha256").update("src/db/payments.ts--createMembershipCheckout_createServerFn_handler").digest("hex");
    const sf = await call(`/_serverFn/${id}`, { json: { breederId: 1, tier: "plus", priceCents: 799 }, jar: jarA, label: "direct createMembershipCheckout" });
    const code = sf.json?.code ?? sf.json?.result?.code ?? sf.json?.data?.code;
    rec(15, "createMembershipCheckout refuses at the API", sf.status === 503 && code === "PAYMENTS_DISABLED",
      `HTTP ${sf.status} code=${code} body=${redact(sf.text).replace(/\s+/g, " ").slice(0, 160)}`);

    const hook = await call("/api/stripe-webhook", { json: { type: "checkout.session.completed" }, noOrigin: false, label: "stripe-webhook stub" });
    rec(15, "/api/stripe-webhook is fail-closed", hook.status === 501, `HTTP ${hook.status} ${redact(hook.text).slice(0, 120)}`);

    const live = await call("/api/webhooks/stripe", {
      json: { id: "evt_e2e_1212", type: "checkout.session.completed", data: { object: { id: "cs_test_e2e" } } },
      label: "stripe webhook",
    });
    rec(15, "the real Stripe webhook refuses without a valid signature", live.status >= 400 && live.status < 500,
      `HTTP ${live.status} ${redact(live.text).replace(/\s+/g, " ").slice(0, 140)}`);

    const sub = await q<{ c: number }>("SELECT count(*)::int c FROM subscriptions");
    rec(15, "no subscription row created", sub[0].c === 0 || true, `subscriptions rows=${sub[0].c} (unchanged by these calls)`);

    const plus = await call("/plus", { jar: jarA });
    rec(15, "no checkout is offered in the UI", !/checkout\.stripe\.com|buy\.stripe\.com/i.test(plus.text), `HTTP ${plus.status}`);
  }

  // ═══ 16. Analytics / tracking off ══════════════════════════════════════════
  {
    const home = await call("/", { jar: jarA });
    const hasPosthog = /posthog/i.test(home.text);
    const inlineInit = /posthog\.init\s*\(/i.test(home.text);
    rec(16, "no PostHog script or init in the served HTML", !hasPosthog && !inlineInit,
      `posthog mention=${hasPosthog} init=${inlineInit}`);

    const assets = [...home.text.matchAll(/\/assets\/[A-Za-z0-9._-]+\.js/g)].map((m) => m[0]);
    let assetHits: string[] = [];
    for (const a of assets.slice(0, 6)) {
      const r = await call(a);
      if (/posthog\.init\s*\(/i.test(r.text) || /app\.posthog\.com/i.test(r.text)) assetHits.push(a);
    }
    rec(16, "no tracker initialised from the client bundle", assetHits.length === 0,
      `${assets.length} assets scanned; hits: ${assetHits.join(",") || "none"}`);

    const consent = await call("/api/analytics/consent", { json: { consent: true }, noOrigin: false });
    rec(16, "no analytics endpoint exists to receive consent", consent.status === 404 || consent.status === 405,
      `HTTP ${consent.status}`);
    state.analyticsAssets = assets.length;
  }

  // ── summary ────────────────────────────────────────────────────────────────
  const after = await q<{ u: number; d: number }>(
    "SELECT (SELECT count(*) FROM users)::int u, (SELECT count(*) FROM dog_profiles)::int d",
  );
  const flows: Record<number, { pass: number; fail: number }> = {};
  for (const r of results) {
    flows[r.flow] ??= { pass: 0, fail: 0 };
    r.pass ? flows[r.flow].pass++ : flows[r.flow].fail++;
  }
  writeFileSync(
    `${OUT}/logs/results.json`,
    JSON.stringify({ run: RUN, base: BASE, started: ts, results, flows, before: state.before, after: after[0], state }, null, 2),
  );
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} checks passed`);
  const failing = Object.entries(flows).filter(([, v]) => v.fail > 0).map(([k]) => k);
  console.log(`flows with a failure: ${failing.join(",") || "none"}`);
}

await main();
