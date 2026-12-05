import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { MarkdownRenderer } from "@/components/tutor/MarkdownRenderer";
import { clearLegacyWorkspaceCache, clearSessionDrafts, draftStorageKey } from "@/lib/assessments/workspace-browser";
import { signSessionCookieValue, verifySessionCookieValue } from "@/lib/auth/crypto";
import { enforceDistributedRateLimit, readValidatedJsonBody, sealServerPayload, unsealServerPayload } from "@/lib/security";

const limits = vi.hoisted(() => ({ consume: vi.fn() }));
vi.mock("@/lib/db/adapter", async (load) => ({
  ...await load<typeof import("@/lib/db/adapter")>(),
  getDatabaseAdapter: () => ({ consumeRateLimit: limits.consume }),
}));

afterEach(() => vi.unstubAllEnvs());

describe("Production security boundaries", () => {
  it("requires a separate preview secret and prevents production session or vault replay", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("SESSION_SECRET", "synthetic-long-production-secret");
    const now = Math.floor(Date.now() / 1000);
    const claims = { sid: "fixture", uid: "fixture-user", provider: "server" as const, iat: now, exp: now + 60 };
    const cookie = signSessionCookieValue(claims);
    const vault = sealServerPayload({ answer: "fixture" });
    expect(verifySessionCookieValue(cookie)).toEqual(claims);
    expect(verifySessionCookieValue(signSessionCookieValue({ ...claims, exp: now }))).toBeNull();

    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("PREVIEW_SESSION_SECRET", "");
    expect(() => signSessionCookieValue(claims)).toThrow("PREVIEW_SESSION_SECRET");
    expect(unsealServerPayload(vault)).toBeNull();
    vi.stubEnv("PREVIEW_SESSION_SECRET", "synthetic-long-production-secret");
    expect(verifySessionCookieValue(cookie)).toBeNull();
    expect(unsealServerPayload(vault)).toBeNull();
    expect(verifySessionCookieValue(signSessionCookieValue(claims))).toEqual(claims);
  });

  it("bounds collections before downstream schema validation", async () => {
    const payload = (size: number) => new Request("http://localhost", {
      method: "POST", body: JSON.stringify({ answers: Array.from({ length: size }, () => null) }),
    });
    await expect(readValidatedJsonBody(payload(25))).resolves.toMatchObject({ answers: expect.any(Array) });
    await expect(readValidatedJsonBody(payload(2049))).rejects.toMatchObject({ statusCode: 413 });
  });

  it("honors and fails closed on the configured cross-endpoint AI budget", async () => {
    vi.stubEnv("AI_GLOBAL_REQUESTS_PER_MINUTE", "7");
    limits.consume.mockReset().mockResolvedValueOnce({ allowed: true, remaining: 8, retryAfterSeconds: 0 })
      .mockResolvedValueOnce({ allowed: false, remaining: 0, retryAfterSeconds: 4 });
    await expect(enforceDistributedRateLimit("ai_tutor:user", 25)).resolves.toMatchObject({ allowed: false, retryAfterSeconds: 4 });
    expect(limits.consume).toHaveBeenLastCalledWith({ bucketKey: "ai_global", limit: 7, windowSeconds: 60 });
    limits.consume.mockResolvedValueOnce({ allowed: true }).mockRejectedValueOnce(new Error("fixture"));
    await expect(enforceDistributedRateLimit("ai_gen:another", 12)).rejects.toMatchObject({ statusCode: 503 });
  });

  it("renders tutor math, tables and code while blocking unsafe markup and trusted math commands", () => {
    const content = [
      "<iframe title=\"untrusted\" src=\"https://example.invalid\"></iframe>",
      "[Unsafe](javascript:fixture)",
      "![Diagram](https://example.invalid/tracker.png)",
      "## Chapter",
      "$x^2$",
      "$$\ny = x^2\n$$",
      "| Variable | Value |\n| --- | --- |\n| x | 2 |",
      String.raw`$\href{https://example.invalid/math-link}{math link}$`,
      "```js\nconst x = 2;\n```",
    ].join("\n\n");
    const html = renderToStaticMarkup(createElement(MarkdownRenderer, { content }));
    expect(html).not.toMatch(/<(iframe|script|img)\b/i);
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="https://example.invalid/math-link"');
    expect(html).toContain('href="https://example.invalid/tracker.png"');
    expect(html).toContain("noopener noreferrer");
    expect(html).toContain("Chapter");
    const inline = /<p(?:\s[^>]*)?><span class="katex">[\s\S]*?<\/p>/.exec(html)?.[0];
    expect(inline).toContain(">x^2</annotation>");
    expect(html).toContain('class="katex-display"');
    expect(html).toContain("<table");
    expect(html).toContain("Variable");
    expect(html).toContain('<pre tabindex="0" aria-label="Code block"');
  });

  it("delivers no-store headers for private APIs and recovery pages", async () => {
    const headers = await nextConfig.headers?.();
    const api = headers?.find((rule) => rule.source.startsWith("/api/"));
    expect(api?.headers).toContainEqual({ key: "Vercel-CDN-Cache-Control", value: "no-store" });
    expect(api?.headers).toContainEqual({ key: "Cache-Control", value: "private, no-store, no-transform" });
    const token = headers?.find((rule) => rule.source.includes("verify-email"));
    expect(token?.headers).toContainEqual({ key: "Referrer-Policy", value: "no-referrer" });
    const publicHeaders = headers?.find((rule) => rule.source === "/:path*");
    const csp = publicHeaders?.headers.find((rule) => rule.key === "Content-Security-Policy")?.value;
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("'unsafe-eval'");
  });
});

describe("Workspace and service worker isolation", () => {
  it("clears legacy private snapshots and signed-out drafts without clearing preferences", () => {
    const keys = new Map([
      ["unitest_ws_v3_user_previous", "fixture private content"],
      ["unitest_ws_v3_guest", "old fixture"],
      [draftStorageKey("account"), "fixture draft"],
      ["theme", "dark"],
    ]);
    const storage = {
      get length() { return keys.size; },
      key: (index: number) => [...keys.keys()][index] ?? null,
      removeItem: (key: string) => keys.delete(key),
    } as unknown as Storage;
    clearLegacyWorkspaceCache(storage);
    expect([...keys.keys()]).toEqual([draftStorageKey("account"), "theme"]);
    clearSessionDrafts(storage);
    expect([...keys.keys()]).toEqual(["theme"]);
  });

  it("bypasses API, recovery token and private route fetches while retaining public assets", () => {
    const worker = readFileSync("public/sw.js", "utf8");
    const listeners = new Map<string, (event: {request: Request; respondWith: () => void}) => void>();
    const host = "https://unitest.example.org";
    runInNewContext(worker, {
      URL,
      self: {
        location: { origin: host },
        addEventListener: (name: string, handler: typeof listeners extends Map<string, infer Fn> ? Fn : never) =>
          listeners.set(name, handler),
      },
      caches: { match: async () => undefined },
      fetch: vi.fn(async () => null),
    });
    const fetchEvent = listeners.get("fetch")!;
    for (const path of ["/api/workspace", "/api/auth/reset-password", "/api/tutor/stream",
      "/verify-email?token=fixture", "/results", "/tutor", "/brand/assessment.json", "/_next/data/private.json"]) {
      const respondWith = vi.fn();
      fetchEvent({ request: new Request(host + path), respondWith });
      expect(respondWith, path).not.toHaveBeenCalled();
    }
    const respondWith = vi.fn();
    fetchEvent({ request: new Request(host + "/_next/static/example.js"), respondWith });
    expect(respondWith).toHaveBeenCalledOnce();
  });
});
