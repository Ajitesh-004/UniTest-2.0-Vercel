import { NextResponse } from "next/server";
import { APP_CONFIG, UPLOAD_CONFIG } from "@/config";
import { allowedGeminiKey } from "@/lib/gemini/access";

export const dynamic = "force-dynamic";

/**
 * Lightweight Cloud Run health and service readiness endpoint.
 * Never exposes internal model routing, storage adapters, or credentials to public callers.
 */
export async function GET() {
  const apiKeyConfigured = Boolean(allowedGeminiKey());

  return NextResponse.json(
    {
      status: "ok",
      service: APP_CONFIG.name,
      version: APP_CONFIG.version,
      uploadLimits: UPLOAD_CONFIG.limits,
      timestamp: new Date().toISOString(),
      gemini: {
        configured: apiKeyConfigured,
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "private, max-age=15",
      },
    }
  );
}
