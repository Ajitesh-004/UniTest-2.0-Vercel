/* UniTest Production Service Worker — Conservative Public Static Asset Allowlist Only */
"use strict";

const CACHE_NAME = "unitest-static-v2.0.8";
const OFFLINE_FALLBACK_URL = "/offline.html";

const PRECACHE_ASSETS = [
  OFFLINE_FALLBACK_URL,
  "/brand/unitest-icon.png",
  "/brand/unitest-logo-horizontal.png",
  "/favicon-32x32.png",
  "/icons/icon-192x192.png",
];

const EXACT_STATIC_ALLOWLIST = new Set([
  "/offline.html",
  "/favicon.ico",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/apple-touch-icon.png",
  "/og-image.png",
  "/unitest-logo.png",
]);

function isCacheableStaticResponse(response) {
  if (!response || !response.ok || response.status !== 200) return false;
  if (response.type !== "basic") return false;
  if (response.headers.get("set-cookie")) return false;
  const cc = (response.headers.get("cache-control") || "").toLowerCase();
  if (cc.includes("no-store") || cc.includes("private")) return false;
  return true;
}

function classifyRequest(request, url) {
  if (request.method !== "GET") return "BYPASS";
  if (url.origin !== self.location.origin) return "BYPASS";

  if (
    request.headers.get("RSC") === "1" ||
    request.headers.get("Next-Router-Prefetch") ||
    url.searchParams.has("_rsc") ||
    url.searchParams.has("token") ||
    url.searchParams.has("code")
  ) {
    return "BYPASS";
  }

  // Strictly never intercept API calls, auth endpoints, Gemini streams, or Next data routes
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/_next/data/") ||
      url.pathname === "/assigned-exams" || url.pathname.startsWith("/assigned-exams/")) {
    return "BYPASS";
  }

  // HTML document navigations are ALWAYS network-only (zero HTML caching); fallback to static /offline.html ONLY when offline
  if (request.mode === "navigate") {
    return "NAVIGATE_NETWORK_ONLY";
  }

  if (url.search !== "") {
    return "BYPASS";
  }

  if (url.pathname.startsWith("/_next/static/")) {
    return "CACHE_FIRST_IMMUTABLE";
  }

  if (
    EXACT_STATIC_ALLOWLIST.has(url.pathname) ||
    /^\/(?:brand|icons)\/[\w-]+\.png$/.test(url.pathname)
  ) {
    return "STALE_WHILE_REVALIDATE";
  }

  return "BYPASS";
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("unitest-") && key !== CACHE_NAME)
            .map((staleKey) => caches.delete(staleKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  const strategy = classifyRequest(request, url);
  if (strategy === "BYPASS") {
    return;
  }

  if (strategy === "NAVIGATE_NETWORK_ONLY") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cachedOffline = await caches.match(OFFLINE_FALLBACK_URL);
        if (cachedOffline) return cachedOffline;
        return new Response(
          "You are currently offline. Reconnect to the internet to use UniTest.",
          {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          }
        );
      })
    );
    return;
  }

  if (strategy === "CACHE_FIRST_IMMUTABLE") {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((networkResponse) => {
          if (isCacheableStaticResponse(networkResponse)) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  if (strategy === "STALE_WHILE_REVALIDATE") {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((networkResponse) => {
            if (isCacheableStaticResponse(networkResponse)) {
              cache.put(request, networkResponse.clone());
            }
            return networkResponse;
          })
          .catch(() => null);

        if (cached) {
          return cached;
        }
        const fresh = await networkPromise;
        if (fresh) return fresh;
        return Response.error();
      })
    );
  }
});
