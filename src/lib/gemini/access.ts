import "server-only";

export function allowedGeminiKey(env = process.env): string | undefined {
  // Production is blocked by default. Only explicitly approved protected synthetic use is supported.
  if (env.VERCEL_ENV === "production" &&
      (env.UNITEST_PUBLIC_ACCESS === "1" || env.UNITEST_PRODUCTION_GEMINI_SYNTHETIC !== "1")) return undefined;

  const key = env.GEMINI_API_KEY?.trim();
  return key && key.length > 10 && key !== "your_gemini_api_key_here" ? key : undefined;
}
