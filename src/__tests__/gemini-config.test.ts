import { afterEach, describe, expect, it, vi } from "vitest";
import { GEMINI_CONFIG } from "@/config";

describe("Gemini model configuration", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the approved defaults for unset or blank variables", () => {
    vi.stubEnv("GEMINI_MODEL_PRIMARY", undefined);
    vi.stubEnv("GEMINI_MODEL_REASONING", "  ");
    vi.stubEnv("GEMINI_MODEL_FALLBACK", undefined);

    expect(GEMINI_CONFIG.primaryModel).toBe("gemini-3.5-flash-lite");
    expect(GEMINI_CONFIG.reasoningModel).toBe("gemini-3.5-flash-lite");
    expect(GEMINI_CONFIG.fallbackModels).toEqual([
      "gemini-3.8-flash",
      "gemini-3.5-flash",
    ]);
  });

  it("reads the primary and reasoning overrides independently", () => {
    vi.stubEnv("GEMINI_MODEL_PRIMARY", "  primary-override  ");
    vi.stubEnv("GEMINI_MODEL_REASONING", " reasoning-override ");

    expect(GEMINI_CONFIG.primaryModel).toBe("primary-override");
    expect(GEMINI_CONFIG.reasoningModel).toBe("reasoning-override");
  });

  it("keeps configured fallbacks in order and appends missing defaults", () => {
    vi.stubEnv(
      "GEMINI_MODEL_FALLBACK",
      " custom-fallback , , gemini-3.5-flash, custom-fallback "
    );

    expect(GEMINI_CONFIG.fallbackModels).toEqual([
      "custom-fallback",
      "gemini-3.5-flash",
      "gemini-3.8-flash",
    ]);
  });
});
