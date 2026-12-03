import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";
import {
  classifyBrowserInstallCapability,
  PWA_BANNER_DISMISSED_STORAGE_KEY,
  PWA_INSTALLED_STORAGE_KEY,
} from "@/components/pwa/PwaProvider";
import { APP_CONFIG } from "@/config";
import {
  classifyServiceWorkerRequest,
  isCacheableStaticResponse,
} from "@/lib/pwa/sw-policy";
import {
  buildPrivateRouteMetadata,
  buildPublicPageMetadata,
  resolvePublicOrigin,
  SITE_DESCRIPTION,
  SITE_TITLE,
} from "@/lib/seo";

const ROOT = process.cwd();

describe("Milestone 7 — Official Branding, PWA Security & SEO Polish", () => {
  it("verifies official brand name, tagline, and all generated logo, favicon, PWA, and OG assets", () => {
    expect(APP_CONFIG.name).toBe("UniTest");
    expect(APP_CONFIG.tagline).toBe(
      "Intelligent Assessment. Personalized Learning."
    );

    const expectedPublicFiles = [
      "public/unitest-logo.png",
      "public/brand/unitest-logo-full.png",
      "public/brand/unitest-logo-horizontal.png",
      "public/brand/unitest-wordmark.png",
      "public/brand/unitest-icon.png",
      "public/brand/unitest-icon-96.png",
      "public/favicon.ico",
      "public/favicon-16x16.png",
      "public/favicon-32x32.png",
      "public/apple-touch-icon.png",
      "public/icons/icon-192x192.png",
      "public/icons/icon-512x512.png",
      "public/icons/icon-maskable-192x192.png",
      "public/icons/icon-maskable-512x512.png",
      "public/og-image.png",
      "public/offline.html",
      "public/sw.js",
    ];

    for (const rel of expectedPublicFiles) {
      const full = path.join(ROOT, ...rel.split("/"));
      expect(fs.existsSync(full), `Expected asset to exist: ${rel}`).toBe(true);
      expect(fs.statSync(full).size).toBeGreaterThan(200);
    }

    // Verify PNG header dimensions for key icons & OG social card
    const checkPngDims = (rel: string, expectedW: number, expectedH: number) => {
      const buf = fs.readFileSync(path.join(ROOT, ...rel.split("/")));
      expect(buf.subarray(0, 4).toString("hex")).toBe("89504e47");
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      expect([w, h], `Dimensions mismatch on ${rel}`).toEqual([
        expectedW,
        expectedH,
      ]);
    };

    checkPngDims("public/favicon-16x16.png", 16, 16);
    checkPngDims("public/favicon-32x32.png", 32, 32);
    checkPngDims("public/apple-touch-icon.png", 180, 180);
    checkPngDims("public/icons/icon-192x192.png", 192, 192);
    checkPngDims("public/icons/icon-512x512.png", 512, 512);
    checkPngDims("public/icons/icon-maskable-192x192.png", 192, 192);
    checkPngDims("public/icons/icon-maskable-512x512.png", 512, 512);
    checkPngDims("public/og-image.png", 1200, 630);
  });

  it("produces a valid W3C Web Application Manifest with standard and maskable icons", () => {
    const m = manifest();
    expect(m.name).toBe("UniTest");
    expect(m.short_name).toBe("UniTest");
    expect(m.description).toBe(
      "AI-powered adaptive assessment and personalized learning platform."
    );
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    expect(m.scope).toBe("/");
    expect(Array.isArray(m.icons)).toBe(true);

    const purposes = new Set((m.icons ?? []).map((i) => i.purpose));
    expect(purposes.has("any")).toBe(true);
    expect(purposes.has("maskable")).toBe(true);
  });

  it("enforces strict Service Worker cache isolation so APIs, auth tokens, streams, and private pages are never cached", () => {
    const origin = "https://unitest-fixture.asia-south1.run.app";

    // 1. All API endpoints & Gemini streams are hard-bypassed
    for (const apiPath of [
      "/api/auth/me",
      "/api/auth/login",
      "/api/auth/logout",
      "/api/auth/verify",
      "/api/auth/forgot-password",
      "/api/auth/reset-password?email=a@b.invalid&token=secret1234567890",
      "/api/assessments/generate",
      "/api/assessments/evaluate",
      "/api/tutor/stream",
      "/api/workspace",
      "/api/classrooms",
    ]) {
      expect(
        classifyServiceWorkerRequest({
          method: "GET",
          url: `${origin}${apiPath}`,
          appOrigin: origin,
        })
      ).toBe("BYPASS");
    }

    // 2. Non-GET mutations and cross-origin requests are hard-bypassed
    expect(
      classifyServiceWorkerRequest({
        method: "POST",
        url: `${origin}/_next/static/chunks/main.js`,
        appOrigin: origin,
      })
    ).toBe("BYPASS");
    expect(
      classifyServiceWorkerRequest({
        method: "GET",
        url: "https://external.example/asset.png",
        appOrigin: origin,
      })
    ).toBe("BYPASS");

    // 3. Email verification & password-reset URLs with query tokens are never cached
    expect(
      classifyServiceWorkerRequest({
        method: "GET",
        url: `${origin}/verify-email?email=student@example.com&token=abc123token`,
        appOrigin: origin,
      })
    ).toBe("BYPASS");
    expect(
      classifyServiceWorkerRequest({
        method: "GET",
        url: `${origin}/reset-password?email=student@example.com&token=xyz789token`,
        appOrigin: origin,
      })
    ).toBe("BYPASS");

    // 4. RSC flight payloads are never cached
    expect(
      classifyServiceWorkerRequest({
        method: "GET",
        url: `${origin}/dashboard?_rsc=1a2b3`,
        appOrigin: origin,
        headers: { RSC: "1" },
      })
    ).toBe("BYPASS");

    // 5. HTML navigations are strictly network-only (zero page caching), with offline fallback
    for (const navPath of [
      "/",
      "/dashboard",
      "/educator",
      "/assess",
      "/results",
      "/tutor",
      "/paper-editor",
      "/profile",
      "/settings",
    ]) {
      expect(
        classifyServiceWorkerRequest({
          method: "GET",
          url: `${origin}${navPath}`,
          appOrigin: origin,
          mode: "navigate",
        })
      ).toBe("NETWORK_ONLY_WITH_OFFLINE_FALLBACK");
    }

    // 6. Only allowlisted immutable chunks and public brand/icon assets are cacheable
    expect(
      classifyServiceWorkerRequest({
        method: "GET",
        url: `${origin}/_next/static/chunks/app-page-abcdef.js`,
        appOrigin: origin,
      })
    ).toBe("CACHE_FIRST_IMMUTABLE");
    expect(
      classifyServiceWorkerRequest({
        method: "GET",
        url: `${origin}/brand/unitest-logo-horizontal.png`,
        appOrigin: origin,
      })
    ).toBe("STALE_WHILE_REVALIDATE_ASSET");

    // 7. Responses with Set-Cookie or Cache-Control: no-store/private are rejected from CacheStorage
    expect(
      isCacheableStaticResponse({
        ok: true,
        status: 200,
        type: "basic",
        setCookie: "unitest_session=secret; HttpOnly; Secure",
      })
    ).toBe(false);
    expect(
      isCacheableStaticResponse({
        ok: true,
        status: 200,
        type: "basic",
        cacheControl: "private, no-store",
      })
    ).toBe(false);
    expect(
      isCacheableStaticResponse({
        ok: true,
        status: 200,
        type: "basic",
        cacheControl: "public, max-age=31536000, immutable",
      })
    ).toBe(true);

    // 8. Offline fallback page honestly communicates connectivity requirement (no fake offline AI claims)
    const offlineHtml = fs.readFileSync(
      path.join(ROOT, "public", "offline.html"),
      "utf8"
    );
    expect(offlineHtml).toContain("currently offline");
    expect(offlineHtml).toContain("internet connection is needed");
  });

  it("prevents localhost canonical leaks and enforces noindex on private/recovery routes", () => {
    const prevBase = process.env.APP_BASE_URL;
    try {
      process.env.APP_BASE_URL = "http://localhost:3000";
      expect(resolvePublicOrigin()).toBeUndefined();

      process.env.APP_BASE_URL = "https://unitest-fixture.asia-south1.run.app";
      expect(resolvePublicOrigin()).toBe(
        "https://unitest-fixture.asia-south1.run.app"
      );

      const pubMeta = buildPublicPageMetadata({
        title: "Sign In",
        pathname: "/login",
      });
      expect(pubMeta.alternates?.canonical).toBe(
        "https://unitest-fixture.asia-south1.run.app/login"
      );

      const privMeta = buildPrivateRouteMetadata({
        title: "Student Dashboard",
        description: "Private student workspace",
      });
      expect(privMeta.robots).toMatchObject({
        index: false,
        follow: false,
      });

      expect(SITE_TITLE).toBe(
        "UniTest — AI-Powered Adaptive Assessment & Personalized Learning"
      );
      expect(SITE_DESCRIPTION).toContain("intelligent assessment platform");
    } finally {
      if (prevBase === undefined) {
        delete process.env.APP_BASE_URL;
      } else {
        process.env.APP_BASE_URL = prevBase;
      }
    }
  });

  it("classifies PWA browser installation support accurately across native, iOS, macOS Safari, Chromium, and unsupported browsers", () => {
    expect(PWA_INSTALLED_STORAGE_KEY).toBe("unitest_pwa_installed_v1");
    expect(PWA_BANNER_DISMISSED_STORAGE_KEY).toBe(
      "unitest_pwa_banner_dismissed_v1"
    );

    expect(
      classifyBrowserInstallCapability({
        userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/131.0.0.0 Mobile Safari/537.36",
        hasBeforeInstallPrompt: true,
      })
    ).toBe("native_prompt");

    expect(
      classifyBrowserInstallCapability({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
        hasBeforeInstallPrompt: false,
      })
    ).toBe("ios_safari");

    expect(
      classifyBrowserInstallCapability({
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 0,
        hasBeforeInstallPrompt: false,
      })
    ).toBe("macos_safari");

    expect(
      classifyBrowserInstallCapability({
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        hasBeforeInstallPrompt: false,
      })
    ).toBe("chromium_menu");

    expect(
      classifyBrowserInstallCapability({
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
        hasBeforeInstallPrompt: false,
      })
    ).toBe("unsupported");
  });
});
