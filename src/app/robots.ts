import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { resolvePublicOrigin } from "@/lib/seo";

export const dynamic = "force-dynamic";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const hdrs = await headers();
  const origin = resolvePublicOrigin(hdrs);

  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/login", "/signup"],
        disallow: [
          "/api/",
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
          "/forgot-password",
          "/reset-password",
          "/verify-email",
          "/offline",
        ],
      },
    ],
    ...(origin ? { sitemap: `${origin}/sitemap.xml` } : {}),
  };
}
