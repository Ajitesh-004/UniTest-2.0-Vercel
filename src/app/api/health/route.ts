import { NextResponse } from "next/server";
import { APP_CONFIG, UPLOAD_CONFIG } from "@/config";

export const dynamic = "force-dynamic";

/**
 * Lightweight Cloud Run health and service readiness endpoint.
 * Never exposes internal model routing, storage adapters, or credentials to public callers.
 */
export async function GET() {
  const apiKeyConfigured = Boolean(
    process.env.GEMINI_API_KEY &&
      process.env.GEMINI_API_KEY.trim().length > 10 &&
      process.env.GEMINI_API_KEY.trim() !== "your_gemini_api_key_here"
  );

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
