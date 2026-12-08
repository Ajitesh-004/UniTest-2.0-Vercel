import "server-only";
import { isIP } from "node:net";
import { isDisposableExamFixture } from "./exams/publication-gate";

export class AppOriginConfigError extends Error {
  constructor() {
    super("The application origin is not configured for this environment. Contact the application administrator.");
  }
}

export function isLoopbackHost(hostname: string) {
  return hostname === "localhost" || hostname.endsWith(".localhost") ||
    hostname === "[::1]" || (isIP(hostname) === 4 && hostname.startsWith("127."));
}

export function getApplicationOrigin(): string {
  const production = process.env.NODE_ENV === "production";
  const preview = process.env.VERCEL_ENV === "preview";
  const raw = process.env.APP_BASE_URL?.trim() || (!production && !preview ? "http://localhost:3000" : "");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppOriginConfigError();
  }
  if (raw === "http://127.0.0.1:3437" && isDisposableExamFixture(url)) return url.origin;
  if (!/^https?:\/\/[^/?#\\]+\/?$/i.test(raw) ||
      url.username || url.password ||
      (url.protocol !== "https:" && (production || preview || !isLoopbackHost(url.hostname)))) {
    throw new AppOriginConfigError();
  }
  if ((production || preview) && (isLoopbackHost(url.hostname) ||
      isIP(url.hostname.replace(/^\[|\]$/g, "")) || !url.hostname.includes(".") ||
      /\.(?:local|internal|test)\.?$/i.test(url.hostname))) {
    throw new AppOriginConfigError();
  }
  if ((process.env.VERCEL || process.env.VERCEL_ENV) && /\.run\.app\.?$/i.test(url.hostname)) {
    throw new AppOriginConfigError();
  }
  if (preview) {
    const previewHosts = [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL];
    if (url.port || !previewHosts.includes(url.host) ||
        process.env.VERCEL_PROJECT_PRODUCTION_URL === url.host) {
      throw new AppOriginConfigError();
    }
  }
  return url.origin;
}
