/**
 * Service worker privacy — runs the real public/sw.js in a vm against an in-memory
 * Cache API. Reading the source for a string cannot prove what it does across an
 * upgrade, a logout or an account switch; this drives the real event handlers.
 *
 *   node scripts/hermetic-test/run.mjs src/lib/service-worker.test.ts
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const SITE = "https://pawls.club";
const SOURCE = readFileSync(join(import.meta.dirname, "..", "..", "public", "sw.js"), "utf8");
const BUILT = SOURCE.replace("{{BUILD_TIME}}", "2000000000000");
/** The cache a client holds today: the name served by pawls.club on 2026-11-01. */
const OLD_CACHE = "pawls-v2-1789573386029";

const PRIVATE_URLS = [
  "/api/match/mine",
  "/api/pawl/friends",
  "/api/match/conversations",
  "/auth/me",
  "/_serverFn/getMyBookings",
  "/friends",
  "/my-qr",
  "/settings",
  "/match",
  "/match/conversations/7",
  "/match/my-dogs",
  "/book/my-bookings",
  "/admin/moderation",
  "/pawl/abcdefghijklmnopqrstuvwxyz012345",
  "/pawl/looks-like-an-image.png",
  "/api/looks-like-an-image.png",
  "/verify-email?token=secret",
  "/reset-password?token=secret",
  "/?subscribed=1",
  "/a-route-added-later",
];

/** A same-origin network answer: `new Response()` alone reports type "default". */
function basic(response: Response): Response {
  const clone = response.clone.bind(response);
  Object.defineProperty(response, "type", { value: "basic" });
  Object.defineProperty(response, "clone", { value: () => basic(clone()) });
  return response;
}

class FakeCache {
  entries = new Map<string, Response>();
  async put(request: Request | string, response: Response) {
    this.entries.set(typeof request === "string" ? request : request.url, response);
  }
  async match(request: Request | string) {
    const hit = this.entries.get(typeof request === "string" ? request : request.url);
    return hit?.clone();
  }
  async addAll(urls: string[]) {
    for (const u of urls) this.entries.set(new URL(u, SITE).href, new Response("public home"));
  }
}

function browser(source = BUILT) {
  const listeners = new Map<string, (event: any) => void>();
  const stores = new Map<string, FakeCache>();
  let network: (request: Request) => Promise<Response> = async () => basic(new Response("from network"));
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new FakeCache());
      return stores.get(name)!;
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    // Searches every cache, as the real API does.
    match: async (request: Request) => {
      for (const c of stores.values()) {
        const hit = await c.match(request);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const self = {
    location: new URL(SITE),
    addEventListener: (type: string, fn: (e: any) => void) => listeners.set(type, fn),
    skipWaiting: () => {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(source, {
    self,
    caches,
    URL,
    Response,
    Set,
    Promise,
    fetch: (r: Request) => network(r),
  });
  const lifecycle = async (type: "install" | "activate") => {
    const waits: Promise<unknown>[] = [];
    listeners.get(type)!({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  /** Null means the worker left the request to the browser. */
  const request = async (path: string, init?: RequestInit): Promise<Response | null> => {
    const req = new Request(new URL(path, SITE), init);
    let answer: Promise<Response> | null = null;
    listeners.get("fetch")!({ request: req, respondWith: (p: Promise<Response>) => (answer = p) });
    return answer ? await answer : null;
  };
  return {
    stores,
    lifecycle,
    request,
    offline: () => {
      network = async () => {
        throw new TypeError("offline");
      };
    },
    online: (fn: (r: Request) => Promise<Response>) => {
      network = fn;
    },
    storedUrls: () => [...stores.values()].flatMap((c) => [...c.entries.keys()]),
  };
}

async function clientWithOldPrivateCache(source?: string) {
  const b = browser(source);
  const old = new FakeCache();
  for (const path of PRIVATE_URLS) old.entries.set(new URL(path, SITE).href, new Response(`léa's data at ${path}`));
  b.stores.set(OLD_CACHE, old);
  return b;
}

describe("service worker privacy", () => {
  test("upgrading removes every older cache and its private responses", async () => {
    const b = await clientWithOldPrivateCache();
    b.stores.set("pawls-v1700000000000", new FakeCache());
    await b.lifecycle("install");
    await b.lifecycle("activate");
    expect([...b.stores.keys()]).toEqual(["pawls-v3-2000000000000"]);
    expect(b.storedUrls()).toEqual([`${SITE}/`]);
  });

  test("the build stamps the cache version (vite replaces the first occurrence only)", () => {
    expect(SOURCE.split("{{BUILD_TIME}}")).toHaveLength(2);
    expect(BUILT).toContain("const BUILD_VERSION = '2000000000000';");
  });

  test("the purge still happens if the build left the placeholder in place", async () => {
    const b = await clientWithOldPrivateCache(SOURCE);
    b.stores.set("pawls-v2-{{BUILD_TIME}}", new FakeCache());
    await b.lifecycle("install");
    await b.lifecycle("activate");
    expect([...b.stores.keys()]).toEqual(["pawls-v3-{{BUILD_TIME}}"]);
  });

  test("private responses are never stored, online or offline", async () => {
    const b = browser();
    await b.lifecycle("install");
    await b.lifecycle("activate");
    for (const path of PRIVATE_URLS) expect(await b.request(path)).toBeNull();
    b.offline();
    for (const path of PRIVATE_URLS) expect(await b.request(path)).toBeNull();
    expect(b.storedUrls()).toEqual([`${SITE}/`]);
  });

  test("after logout or an account switch, offline replay shows nothing from the last user", async () => {
    const b = await clientWithOldPrivateCache();
    await b.lifecycle("install");
    await b.lifecycle("activate");
    b.online(async (r) => basic(new Response(`personal page for ${new URL(r.url).pathname}`)));
    for (const path of PRIVATE_URLS) await b.request(path);
    b.offline();
    for (const path of PRIVATE_URLS) expect(await b.request(path)).toBeNull();
    expect(b.storedUrls().some((u) => u.includes("friends") || u.includes("auth"))).toBe(false);
  });

  test("a cache recreated by a retiring worker is not read", async () => {
    const b = browser();
    await b.lifecycle("install");
    await b.lifecycle("activate");
    // A fetch begun by the previous worker finishes after this one took over.
    const late = new FakeCache();
    late.entries.set(`${SITE}/home`, new Response("léa's private leftovers"));
    late.entries.set(`${SITE}/assets/app.js`, new Response("léa's private leftovers"));
    b.stores.set(OLD_CACHE, late);
    b.offline();
    expect((await b.request("/home"))!.status).toBe(503);
    expect((await b.request("/assets/app.js"))!.status).toBe(503);
  });

  test("public pages and assets still work offline, and errors are not stored", async () => {
    const b = browser();
    await b.lifecycle("install");
    await b.lifecycle("activate");
    await b.request("/privacy");
    await b.request("/assets/app-abc123.js");
    b.online(async () => basic(new Response("boom", { status: 500 })));
    await b.request("/terms");
    b.offline();
    expect(await (await b.request("/privacy"))!.text()).toBe("from network");
    expect(await (await b.request("/assets/app-abc123.js"))!.text()).toBe("from network");
    expect(await (await b.request("/"))!.text()).toBe("public home");
    expect((await b.request("/terms"))!.status).toBe(503);
  });

  test("POSTs and other sites are not touched", async () => {
    const b = browser();
    await b.lifecycle("activate");
    expect(await b.request("/privacy", { method: "POST", body: "x" })).toBeNull();
    expect(await b.request("https://uploads.example/photo.png")).toBeNull();
    expect(b.storedUrls()).toEqual([]);
  });
});
