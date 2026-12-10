import "server-only";
import { AuthError } from "@/lib/auth/error";
import { launchPolicyVersion } from "@/lib/launch-policy";
import type { UserProfile } from "@/lib/schemas";

const productionOrigin = "https://unitest-ai.vercel.app";
const productionProject = "prj_rveJhC9O7VnzLPNDCYBsmMfMfxNQ";

export function allowedGeminiKey(env = process.env): string | undefined {
  // Keep the public data path closed while free-tier inputs are unrestricted.
  if (env.VERCEL_ENV === "production" && (env.UNITEST_PUBLIC_ACCESS === "1" ||
      env.VERCEL !== "1" || env.VERCEL_PROJECT_ID !== productionProject ||
      env.VERCEL_GIT_COMMIT_REF !== "main" || env.APP_BASE_URL !== productionOrigin)) return undefined;

  const key = env.GEMINI_API_KEY?.trim();
  return key && key.length > 10 && key !== "your_gemini_api_key_here" ? key : undefined;
}

export function requireEligibleGeminiActor(request: Request, user: UserProfile, env = process.env) {
  if (env.VERCEL_ENV !== "production" || !allowedGeminiKey(env)) return;

  // Missing or unsupported geolocation denies access.
  if (new URL(request.url).origin !== productionOrigin ||
      request.headers.get("x-vercel-ip-country") !== "IN") {
    throw new AuthError("AI is unavailable from this location or URL.", 403, "GEMINI_LOCATION_REQUIRED");
  }
  if (!user.emailVerified || user.launchEligibility?.policyVersion !== launchPolicyVersion ||
      user.launchEligibility.adultConfirmed !== true) {
    throw new AuthError("AI requires a verified adult account with the current policy acknowledgment.", 403, "GEMINI_ELIGIBILITY_REQUIRED");
  }
}

export function hasDirectGeminiIdentifier(text: string): boolean {
  return /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\b(?:https?:\/\/)?(?:drive\.google\.com|docs\.google\.com|onedrive\.live\.com)\/|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|AIza[A-Za-z0-9_-]{35}|AQ\.[A-Za-z0-9_-]{20,})\b/i.test(text);
}
