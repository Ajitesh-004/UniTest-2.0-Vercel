/**
 * Conservative Service Worker Security & Cache Isolation Policy for UniTest.
 *
 * Mirrors the exact allowlist/denylist enforced inside `public/sw.js` so automated unit tests
 * can verify that sensitive routes, APIs, tokens, RSC flight payloads, and private pages
 * are NEVER cached under any circumstance.
 */

export const ALLOWLISTED_EXACT_STATIC_PATHS = new Set([
  "/offline.html",
  "/favicon.ico",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/apple-touch-icon.png",
  "/og-image.png",
  "/unitest-logo.png",
]);

export const ALLOWLISTED_STATIC_PREFIXES = [
  "/_next/static/",
  "/brand/",
  "/icons/",
] as const;

export const SENSITIVE_DENYLIST_PREFIXES = [
  "/api/",
  "/_next/data/",
  "/dashboard",
  "/educator",
  "/create",
  "/assess",
  "/results",
  "/history",
  "/mastery",
  "/roadmap",
  "/tutor",
  "/classrooms",
  "/paper-editor",
  "/profile",
  "/settings",
  "/login",
  "/signup",
  "/verify-email",
  "/forgot-password",
  "/reset-password",
] as const;

export interface SwRequestDescriptor {
  method: string;
  url: string;
  appOrigin: string;
  mode?: string;
  headers?: Record<string, string | null | undefined>;
}

export type SwFetchStrategy =
  | "BYPASS"
  | "NETWORK_ONLY_WITH_OFFLINE_FALLBACK"
  | "CACHE_FIRST_IMMUTABLE"
  | "STALE_WHILE_REVALIDATE_ASSET";

export function classifyServiceWorkerRequest(
  req: SwRequestDescriptor
): SwFetchStrategy {
  if (req.method.toUpperCase() !== "GET") {
    return "BYPASS";
  }

  let parsed: URL;
  try {
    parsed = new URL(req.url);
  } catch {
    return "BYPASS";
  }

  if (parsed.origin !== req.appOrigin) {
    return "BYPASS";
  }

  const hdrs = req.headers ?? {};
  const rsc = hdrs["rsc"] ?? hdrs["RSC"];
  const routerPrefetch =
    hdrs["next-router-prefetch"] ?? hdrs["Next-Router-Prefetch"];

  if (
    rsc === "1" ||
    Boolean(routerPrefetch) ||
    parsed.searchParams.has("_rsc") ||
    parsed.searchParams.has("token") ||
    parsed.searchParams.has("code")
  ) {
    return "BYPASS";
  }

  // Never cache or intercept API calls or Next.js data payloads
  if (
    parsed.pathname.startsWith("/api/") ||
    parsed.pathname.startsWith("/_next/data/")
  ) {
    return "BYPASS";
  }

  // Document navigations are ALWAYS network-only (never cached), falling back ONLY to static /offline.html if disconnected
  if (req.mode === "navigate") {
    return "NETWORK_ONLY_WITH_OFFLINE_FALLBACK";
  }

  // Only query-free public static assets may enter CacheStorage
  if (parsed.search !== "") {
    return "BYPASS";
  }

  if (parsed.pathname.startsWith("/_next/static/")) {
    return "CACHE_FIRST_IMMUTABLE";
  }

  if (
    ALLOWLISTED_EXACT_STATIC_PATHS.has(parsed.pathname) ||
    ALLOWLISTED_STATIC_PREFIXES.some((prefix) =>
      parsed.pathname.startsWith(prefix)
    )
  ) {
    return "STALE_WHILE_REVALIDATE_ASSET";
  }

  return "BYPASS";
}

export function isCacheableStaticResponse(res: {
  ok: boolean;
  status: number;
  type?: string;
  cacheControl?: string | null;
  setCookie?: string | null;
}): boolean {
  if (!res.ok || res.status !== 200) return false;
  if (res.type && res.type !== "basic") return false;
  if (res.setCookie && res.setCookie.trim().length > 0) return false;
  const cc = (res.cacheControl ?? "").toLowerCase();
  if (cc.includes("no-store") || cc.includes("private")) return false;
  return true;
}
