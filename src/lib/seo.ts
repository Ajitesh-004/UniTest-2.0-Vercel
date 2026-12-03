import type { Metadata } from "next";

export const SITE_NAME = "UniTest";
export const SITE_TITLE =
  "UniTest — AI-Powered Adaptive Assessment & Personalized Learning";
export const SITE_DESCRIPTION =
  "UniTest is an intelligent assessment platform that helps students identify knowledge gaps, receive personalized feedback and master concepts, while empowering educators to create high-quality assessments and monitor learning progress.";

function isLocalhostHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "0.0.0.0" ||
    h === "[::1]" ||
    h.endsWith(".localhost")
  );
}

/**
 * Resolves the configured public HTTPS application origin without ever hardcoding
 * or emitting `localhost` URLs in canonical tags, Open Graph tags, or sitemaps.
 */
export function resolvePublicOrigin(requestHeaders?: Headers): string | undefined {
  const candidates = [
    process.env.APP_BASE_URL?.trim(),
    process.env.NEXT_PUBLIC_APP_URL?.trim(),
    process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}`
      : undefined,
    process.env.VERCEL_URL?.trim()
      ? `https://${process.env.VERCEL_URL.trim()}`
      : undefined,
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      if (
        (parsed.protocol === "https:" || parsed.protocol === "http:") &&
        !isLocalhostHost(parsed.hostname)
      ) {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed candidate
    }
  }

  if (requestHeaders) {
    const rawHost =
      requestHeaders.get("x-forwarded-host")?.split(",")[0]?.trim() ||
      requestHeaders.get("host")?.trim();
    if (rawHost) {
      const hostOnly = rawHost.split(":")[0] ?? rawHost;
      if (!isLocalhostHost(hostOnly)) {
        const proto =
          requestHeaders.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
          "https";
        return `${proto}://${rawHost}`;
      }
    }
  }

  return undefined;
}

export function buildPublicPageMetadata(params: {
  title?: string;
  description?: string;
  pathname: string;
}): Metadata {
  const origin = resolvePublicOrigin();
  const canonicalUrl = origin ? `${origin}${params.pathname}` : undefined;

  return {
    ...(params.title ? { title: params.title } : {}),
    description: params.description ?? SITE_DESCRIPTION,
    ...(canonicalUrl
      ? {
          alternates: {
            canonical: canonicalUrl,
          },
        }
      : {}),
    robots: {
      index: true,
      follow: true,
    },
  };
}

export function buildPrivateRouteMetadata(params: {
  title: string;
  description: string;
}): Metadata {
  return {
    title: params.title,
    description: params.description,
    robots: {
      index: false,
      follow: false,
      nocache: true,
      googleBot: {
        index: false,
        follow: false,
        noimageindex: true,
      },
    },
  };
}
