/* ===== sw.js — caches app assets + uploaded media so everything loads fast =====
   v2: fixes the "permanent loading screen on Chrome" bug. The old
   stale-while-revalidate handler below matched cached app JS/HTML with
   `{ ignoreSearch: true }`, which strips the `?v=<BUILD_VERSION>` query
   string before comparing. That meant a hit against an OLD cached script
   (from a previous deploy) was returned instantly even though the page
   asked for a NEWER `?v=` — Chrome's more aggressive SW-cache reuse made
   this show up there far more often than on other browsers. A stale
   js/config.js or js/store.js served instead of the current one is exactly
   what causes "DC is not defined" / boot never resolving. Switched to
   network-first for same-origin app assets (falling back to cache only when
   truly offline), and the cache name is bumped so every existing
   installation throws away its old, potentially-poisoned cache on next
   activate. */
const APP_CACHE = 'dc-app-v2';
const MEDIA_CACHE = 'dc-media-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== APP_CACHE && k !== MEDIA_CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// hosts whose responses are safe to cache long-term (immutable uploaded media)
const MEDIA_HOSTS = ['kappa.lol', 'tmpfiles.org', 'firebasestorage.googleapis.com', 'i.klipy.com', 'static.klipy.com', 'media.klipy.com'];

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch { return; }

  // uploaded media / GIFs → cache-first (they never change), fast repeat loads
  if (MEDIA_HOSTS.some(h => url.hostname.endsWith(h))) {
    e.respondWith((async () => {
      const cache = await caches.open(MEDIA_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
        return res;
      } catch { return hit || Response.error(); }
    })());
    return;
  }

  // same-origin app assets (js/css/html) → NETWORK-FIRST. Must match the
  // exact request (query string included, so a `?v=` bump is never masked
  // by a stale hit) and must actually wait on the network before falling
  // back to cache, or a version bump would never be picked up on Chrome
  // until the cache happened to expire on its own — which it never does.
  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(APP_CACHE);
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        // offline / network hiccup — fall back to the exact cached version,
        // or (last resort) any previously cached response ignoring the
        // query string, so a repeat visit still boots instead of hanging.
        const exact = await cache.match(req);
        if (exact) return exact;
        const any = await cache.match(req, { ignoreSearch: true });
        if (any) return any;
        return Response.error();
      }
    })());
  }
});
