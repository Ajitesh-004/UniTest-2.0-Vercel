import type { NextConfig } from "next";

const development = process.env.NODE_ENV === "development";
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${development ? " ws: wss:" : ""}`,
  "worker-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
  {
    key: "Content-Security-Policy",
    value: contentSecurityPolicy,
  },
  ...(process.env.VERCEL_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=15552000" }]
    : []),
];

const nextConfig: NextConfig = {
  // The Docker image consumes standalone output. Vercel packages the Next.js routes directly.
  output: process.env.VERCEL === "1" || process.env.UNITEST_EXAM_FIXTURE_BUILD === "1" ? undefined : "standalone",
  env: {
    UNITEST_EXAM_FIXTURE_BUILD: process.env.UNITEST_EXAM_FIXTURE_BUILD === "1" &&
      !process.env.VERCEL && !process.env.VERCEL_ENV && !process.env.K_SERVICE ? "1" : "0",
  },
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: [
    "nodemailer",
    "@neondatabase/serverless",
    "ws",
  ],
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts", "motion"],
  },
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          ...securityHeaders,
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Service-Worker-Allowed",
            value: "/",
          },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [
          ...securityHeaders,
          {
            key: "Cache-Control",
            value: "public, max-age=0, must-revalidate",
          },
        ],
      },
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        source: "/:path(verify-email|reset-password)",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
      {
        source: "/api/((?!health$).*)",
        headers: [
          ...securityHeaders,
          {
            key: "Cache-Control",
            value: "private, no-store, no-transform",
          },
          { key: "Vercel-CDN-Cache-Control", value: "no-store" },
        ],
      },
      {
        source: "/assigned-exams/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Vercel-CDN-Cache-Control", value: "no-store" },
        ],
      },
    ];
  },
};

export default nextConfig;
