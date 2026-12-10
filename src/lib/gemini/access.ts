import "server-only";
import { AuthError } from "@/lib/auth/error";
import { launchPolicyVersion } from "@/lib/launch-policy";
import type { UserProfile } from "@/lib/schemas";

export function allowedGeminiKey(env = process.env): string | undefined {
  // Production is blocked by default. Only explicitly approved protected synthetic use is supported.
  if (env.VERCEL_ENV === "production" &&
      (env.UNITEST_PUBLIC_ACCESS === "1" || env.UNITEST_PRODUCTION_GEMINI_SYNTHETIC !== "1")) return undefined;

  const key = env.GEMINI_API_KEY?.trim();
  return key && key.length > 10 && key !== "your_gemini_api_key_here" ? key : undefined;
}

export function requireProtectedGeminiActor(request: Request, user: UserProfile, env = process.env) {
  if (env.VERCEL_ENV !== "production" || !allowedGeminiKey(env)) return;

  // The initial approval and test cohort are India-only. Missing geolocation denies access.
  if (env.VERCEL !== "1" || new URL(request.url).origin !== env.APP_BASE_URL ||
      request.headers.get("x-vercel-ip-country") !== "IN") {
    throw new AuthError("AI testing is unavailable from this location or URL.", 403, "GEMINI_LOCATION_REQUIRED");
  }
  const allowedAccounts = (env.UNITEST_PRODUCTION_GEMINI_TEST_UIDS ?? "").split(",").map(uid => uid.trim());
  if (!user.emailVerified || user.launchEligibility?.policyVersion !== launchPolicyVersion ||
      user.launchEligibility.adultConfirmed !== true || !allowedAccounts.includes(user.uid)) {
    throw new AuthError("AI is limited to approved adult test accounts. Review your eligibility in Settings.", 403, "GEMINI_TEST_ACCESS_REQUIRED");
  }
}

export function hasDirectGeminiIdentifier(text: string): boolean {
  return /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\b(?:https?:\/\/)?(?:drive\.google\.com|docs\.google\.com|onedrive\.live\.com)\/|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|AIza[A-Za-z0-9_-]{35}|AQ\.[A-Za-z0-9_-]{20,})\b/i.test(text);
}
