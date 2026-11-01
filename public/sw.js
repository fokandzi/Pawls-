// Pawls service worker — auto-updating with network-first HTML + versioned caches
// P0-B hydration fix: hashed /assets/* chunks are network-first so a stale cache
// can NEVER serve an old chunk against new HTML (the "Cannot set properties of
// undefined (setting 'Activity')" class of crash).
//
// Privacy rule: this worker stores only what is listed as public below. Anything
// else, including a route added later, is left to the browser and never stored, so
// nothing about one account can be replayed offline after a logout or to the next
// person on a shared device. Earlier versions stored every GET, private API and page
// responses included. The prefix moved to pawls-v3- so activation removes those
// caches even from a build that failed to stamp BUILD_VERSION.
//
// Keep the build placeholder out of comments: vite.config.ts replaces only its first
// occurrence, so a mention above BUILD_VERSION would leave the constant unstamped.
const CACHE_PREFIX = 'pawls-v3-';
const BUILD_VERSION = '{{BUILD_TIME}}';
const STATIC_CACHE = CACHE_PREFIX + BUILD_VERSION;
// Anything starting with 'pawls-v' matches every older cache family, so activation
// purges them all.
const CACHE_FAMILY_PREFIX = 'pawls-v';
// Assets we pre-cache on install
const PRECACHE_URLS = ['/'];
// Pages with the same content for every visitor. Add to this list only if that
// remains true: a page that shows anything about the signed-in user must stay out.
const PUBLIC_PAGES = new Set(['/', '/home', '/privacy', '/terms', '/community-guidelines', '/safety', '/press']);
// Never stored, whatever their name looks like.
const PRIVATE_PREFIXES = ['/api/', '/auth/', '/pawl/', '/_serverFn/', '/admin'];
function isUnversionedStatic(pathname) {
  return (
    pathname.startsWith('/logo') ||
    pathname.startsWith('/icon') ||
    pathname.startsWith('/apple-touch-icon') ||
    pathname.endsWith('.png') ||
    pathname.endsWith('.svg') ||
    pathname.endsWith('.woff2')
  );
}
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (PRIVATE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return;
  // Hashed build assets (JS, CSS): network-first with cache fallback for offline.
  // Content-hashed filenames mean we never need to serve a cached copy when the
  // network is available — and when it isn't, any cached copy is better than a
  // dead page. Serving old hashes against new HTML is impossible by construction.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(networkFirst(event.request));
    return;
  }
  // Unversioned images/fonts (logo, icons): cache-first with network fallback.
  if (isUnversionedStatic(url.pathname)) {
    event.respondWith(cacheFirst(event.request));
    return;
  }
  // Public pages: network-first so users always get the latest build. A query
  // string can carry a token or a per-visitor state, so only the bare page is stored.
  if (PUBLIC_PAGES.has(url.pathname) && !url.search) {
    event.respondWith(networkFirst(event.request));
  }
  // Everything else belongs to the browser and the network.
});
// Install: pre-cache and take over immediately
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => {
      return cache.addAll(PRECACHE_URLS);
    })
  );
  // Skip waiting so the new SW activates immediately
  self.skipWaiting();
});
// Activate: clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name.startsWith(CACHE_FAMILY_PREFIX) && name !== STATIC_CACHE)
          .map((name) => caches.delete(name))
      );
    }).then(() => {
      // Claim all clients so the new SW controls them immediately
      return self.clients.claim();
    })
  );
});
// Only this build's cache is read. caches.match() would search every cache,
// including an older one a retiring worker recreated after this one activated.
async function store(request, response) {
  if (!response.ok || response.type !== 'basic') return;
  const cache = await caches.open(STATIC_CACHE);
  await cache.put(request, response);
}
async function readCache(request) {
  const cache = await caches.open(STATIC_CACHE);
  return cache.match(request);
}
// Network-first strategy: try network, fall back to cache
async function networkFirst(request) {
  try {
    const response = await fetch(request);
    // Cache the fresh response (for offline resilience only)
    await store(request, response.clone());
    return response;
  } catch {
    const cached = await readCache(request);
    return cached || new Response('Offline — please check your connection.', { status: 503 });
  }
}
// Cache-first strategy: try cache, fall back to network
async function cacheFirst(request) {
  const cached = await readCache(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    await store(request, response.clone());
    return response;
  } catch {
    return new Response('Offline', { status: 503 });
  }
}
