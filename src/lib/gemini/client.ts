import "server-only";
import { FinishReason, GoogleGenAI, type Part, type Schema } from "@google/genai";
import type { ZodType } from "zod";
import { GEMINI_CONFIG } from "@/config";
import { logger } from "@/lib/logger";
import { createId } from "@/lib/utils";
import { allowedGeminiKey, hasDirectGeminiIdentifier } from "./access";
import { GeminiResponseError, runGeminiOperation, throwIfGeminiCancelled } from "./reliability";

export { GeminiServiceError } from "./reliability";

/**
 * Core server-side Google Gen AI (@google/genai) client wrapper.
 *
 * Features:
 * - Strict server-side API key verification (never exposed to browser).
 * - Configurable primary, reasoning, and fallback models.
 * - Bounded exponential backoff with random jitter on transient 429/5xx/network errors.
 * - Automatic fallback across configured models when an endpoint is unavailable or overloaded.
 * - Structured JSON generation (`responseMimeType: "application/json"` + `responseSchema`)
 *   paired with server-side Zod validation.
 */

export class ClientValidationError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "ClientValidationError";
  }
}

export class GeminiConfigError extends Error {
  public readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = "GeminiConfigError";
  }
}

export function validateGeminiText(text: string) {
  if (process.env.VERCEL_ENV === "production" && hasDirectGeminiIdentifier(text)) {
    throw new ClientValidationError("Remove email addresses, private document links, and credentials before using AI.");
  }
}

let cachedClient: GoogleGenAI | null = null;
let cachedKey: string | null = null;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = allowedGeminiKey();
  if (!apiKey) {
    throw new GeminiConfigError(
      "AI features are unavailable on this deployment."
    );
  }
  if (!cachedClient || cachedKey !== apiKey) {
    // Leave SDK retryOptions unset. This SDK version otherwise replaces failed
    // HTTP responses before the application can read their status and details.
    cachedClient = new GoogleGenAI({ apiKey });
    cachedKey = apiKey;
  }
  return cachedClient;
}

function extractCleanJsonText(rawText: string): string {
  const trimmed = rawText.trim();
  if (trimmed.startsWith("```")) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
  }
  return trimmed;
}

export interface StructuredGeminiOptions<T> {
  operation: string;
  tier?: "primary" | "reasoning";
  systemInstruction: string;
  parts: Part[];
  responseSchema: Schema;
  zodSchema: ZodType<T>;
  temperature?: number;
  signal?: AbortSignal;
  deadlineAt?: number;
}

export async function generateStructuredWithRetry<T>(
  options: StructuredGeminiOptions<T>
): Promise<{ data: T; modelUsed: string }> {
  throwIfGeminiCancelled(options.signal, options.deadlineAt);
  for (const part of options.parts) if (part.text) validateGeminiText(part.text);
  const client = getGeminiClient();
  const requestId = createId("req");
  const preferredModel =
    options.tier === "reasoning" ? GEMINI_CONFIG.reasoningModel : GEMINI_CONFIG.primaryModel;

  return runGeminiOperation({
    operation: options.operation,
    requestId,
    preferredModel,
    signal: options.signal,
    deadlineAt: options.deadlineAt,
    attemptTimeoutMs: GEMINI_CONFIG.retry.structuredAttemptTimeoutMs,
    deadlineMs: GEMINI_CONFIG.retry.structuredDeadlineMs,
  }, async ({ model, signal }) => {
    const startMs = Date.now();
    const response = await client.models.generateContent({
      model,
      contents: [{ role: "user", parts: options.parts }],
      config: {
        abortSignal: signal,
        systemInstruction: options.systemInstruction,
        temperature: options.temperature ?? 0.3,
        responseMimeType: "application/json",
        responseSchema: options.responseSchema,
      },
    });
    signal.throwIfAborted();
    const finishReason = response.candidates?.[0]?.finishReason;
    if (finishReason && finishReason !== FinishReason.STOP &&
        finishReason !== FinishReason.FINISH_REASON_UNSPECIFIED) {
      throw new GeminiResponseError();
    }
    const rawText = response.text;
    if (!rawText?.trim()) throw new GeminiResponseError();

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(extractCleanJsonText(rawText));
    } catch {
      throw new GeminiResponseError();
    }
    const validated = options.zodSchema.safeParse(parsedJson);
    if (!validated.success) throw new GeminiResponseError();

    logger.info(options.operation, {
      requestId,
      model,
      status: "success",
      durationMs: Date.now() - startMs,
      promptTokens: response.usageMetadata?.promptTokenCount,
      candidatesTokens: response.usageMetadata?.candidatesTokenCount,
      totalTokens: response.usageMetadata?.totalTokenCount,
    });
    return { data: validated.data, modelUsed: model };
  });
}
