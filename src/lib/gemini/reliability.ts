import "server-only";
import { GEMINI_CONFIG } from "@/config";
import { logger } from "@/lib/logger";

export class GeminiServiceError extends Error {
  constructor(message: string, public readonly statusCode = 502) {
    super(message);
    this.name = "GeminiServiceError";
  }
}

export class GeminiResponseError extends Error {}

const failures = {
  model: { action: "fallback", status: 503, message: "No configured AI model could handle this request. Try again later." },
  modelQuota: { action: "fallback", status: 429, message: "AI model quota is currently unavailable. Try again later." },
  quota: { action: "stop", status: 429, message: "The AI service quota is currently exhausted. Try again later." },
  rate: { action: "retry", status: 429, message: "The AI service is rate-limited. Try again later." },
  configuration: { action: "stop", status: 503, message: "The AI service configuration needs attention. Contact support if this continues." },
  invalid: { action: "stop", status: 502, message: "The AI service could not process this request. Check your input or contact support." },
  transient: { action: "retry", status: 503, message: "The AI service is temporarily unavailable. Try again shortly." },
  timeout: { action: "retry", status: 504, message: "The AI request timed out. Please try again." },
  response: { action: "retry", status: 502, message: "The AI service returned an incomplete or invalid response. Please try again." },
  unknown: { action: "stop", status: 502, message: "The AI service could not complete this request. Please try again." },
  cancelled: { action: "stop", status: 499, message: "The AI request was cancelled." },
} as const;

type FailureKind = keyof typeof failures;
type Failure = { kind: FailureKind; httpStatus?: number; retryAfterMs?: number };

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? value as Record<string, unknown>
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// The SDK exposes HTTP status and serializes Google's error envelope into message.
// Failure responses do not retain HTTP headers, so RetryInfo is the provider delay source.
function classify(error: unknown): Failure {
  if (error instanceof GeminiResponseError) return { kind: "response" };
  const err = asRecord(error);
  const message = (typeof error === "string" ? error : asString(err.message)).trim();
  let envelope = asRecord(err.error);
  if (message.startsWith("{")) {
    try {
      envelope = asRecord(asRecord(JSON.parse(message)).error);
    } catch {
      // An unparseable message supplies no structured provider details.
    }
  }
  const details = Array.isArray(envelope.details) ? envelope.details.map(asRecord) : [];
  const info = details.filter(detail => detail["@type"] === "type.googleapis.com/google.rpc.ErrorInfo");
  const violations = details
    .filter(detail => detail["@type"] === "type.googleapis.com/google.rpc.QuotaFailure")
    .flatMap(detail => Array.isArray(detail.violations) ? detail.violations.map(asRecord) : []);
  const reasons = new Set(info.map(detail => detail.reason));
  const rpcStatus = asString(envelope.status);
  const code = err.status ?? envelope.code;
  const httpStatus = typeof code === "number" ? code : undefined;
  const text = (asString(envelope.message) || message).toLowerCase();
  const result = (kind: FailureKind): Failure => ({ kind, httpStatus });

  if (httpStatus === 401 || rpcStatus === "UNAUTHENTICATED" || reasons.has("API_KEY_INVALID") ||
      reasons.has("BILLING_DISABLED") || reasons.has("SERVICE_DISABLED") ||
      /\b(?:api key not valid|invalid api key)\b/.test(text)) return result("configuration");

  const explicitModelError = reasons.has("MODEL_NOT_FOUND") || reasons.has("MODEL_NOT_SUPPORTED") ||
    reasons.has("MODEL_ACCESS_DENIED") ||
    /\b(?:invalid model|models?\b[^\n]{0,140}\b(?:not found|does not exist|does not support|not supported|not available|access denied|not allowed))\b/.test(text) ||
    /\b(?:not supported|no access|do not have access) (?:for|to|by) (?:this |the )?(?:requested )?model\b/.test(text);

  if (httpStatus === 429 || rpcStatus === "RESOURCE_EXHAUSTED") {
    const quotaLimits = violations.map(violation => {
      const dimensions = asRecord(violation.quotaDimensions);
      return { dimensions, id: asString(violation.quotaId) || asString(violation.quotaMetric), limit: violation.quotaValue };
    });
    for (const detail of info) {
      const metadata = asRecord(detail.metadata);
      if (metadata.quota_limit) {
        quotaLimits.push({ dimensions: metadata, id: asString(metadata.quota_limit), limit: metadata.quota_limit_value });
      }
    }
    const hardLimits = quotaLimits.filter(({ id, limit }) =>
      limit === 0 || limit === "0" || /perday|per_day|daily/i.test(id));
    const isModelLimit = ({ id, dimensions }: typeof quotaLimits[number]) =>
      Boolean(dimensions.model) || /permodel|per_model/i.test(id);
    const projectExhausted = hardLimits.some(limit =>
      !isModelLimit(limit) && (Boolean(limit.dimensions.project || limit.dimensions.consumer) ||
        /perproject|per_project/i.test(limit.id))) ||
      /\b(?:project[- ]wide quota|quota for (?:this|your) project)\b[^.\n]*\b(?:exhausted|exceeded|limit: 0)\b/.test(text);
    if (projectExhausted) return result("quota");
    if (hardLimits.some(isModelLimit) ||
        /\blimit:\s*0\s*,\s*model:\s*[a-z0-9]/.test(text)) return result("modelQuota");

    const retryAfterMs = details.reduce<number | undefined>((longest, detail) => {
      if (detail["@type"] !== "type.googleapis.com/google.rpc.RetryInfo") return longest;
      const delay = /^(\d+(?:\.\d{1,9})?)s$/.exec(asString(detail.retryDelay));
      return delay ? Math.max(longest ?? 0, Math.ceil(Number(delay[1]) * 1000)) : longest;
    }, undefined);
    return { ...result("rate"), retryAfterMs };
  }
  if (explicitModelError && (!httpStatus || [400, 403, 404, 501].includes(httpStatus))) return result("model");
  if (httpStatus === 403 || rpcStatus === "PERMISSION_DENIED") return result("configuration");
  if (httpStatus === 408 || httpStatus === 504 || rpcStatus === "DEADLINE_EXCEEDED" ||
      err.name === "TimeoutError") return result("timeout");
  if ([500, 502, 503].includes(httpStatus ?? 0) ||
      ["INTERNAL", "UNAVAILABLE"].includes(rpcStatus) ||
      /^(?:fetch failed|network error|socket hang up)$/i.test(message) ||
      /^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)$/
        .test(asString(asRecord(err.cause).code) || asString(err.code))) return result("transient");
  if (httpStatus === 400 || rpcStatus === "INVALID_ARGUMENT") return result("invalid");
  return result("unknown");
}

interface Attempt {
  model: string;
  signal: AbortSignal;
  commitOutput: () => void;
}

interface Operation {
  preferredModel: string;
  operation: string;
  requestId: string;
  signal?: AbortSignal;
  attemptTimeoutMs: number;
  deadlineMs: number;
  deadlineAt?: number;
}

// Leave a usable window for a new SDK attempt when a route budget applies.
const MIN_ROUTE_ATTEMPT_MS = 10_000;

export function createGeminiRouteDeadline(maxDurationSeconds: number, reserveSeconds: number): number {
  return Date.now() + (maxDurationSeconds - reserveSeconds) * 1_000;
}

export function throwIfGeminiCancelled(signal?: AbortSignal, deadlineAt?: number): void {
  if (signal?.aborted) throw serviceError("cancelled");
  if (deadlineAt !== undefined && Date.now() >= deadlineAt) throw serviceError("timeout");
}

function serviceError(kind: FailureKind): GeminiServiceError {
  const { message, status } = failures[kind];
  return new GeminiServiceError(message, status);
}

function waitForRetry(delay: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    throwIfGeminiCancelled(signal);
    const cancel = () => {
      clearTimeout(timer);
      reject(serviceError("cancelled"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, delay);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

export async function runGeminiOperation<T>(
  options: Operation,
  invoke: (attempt: Attempt) => Promise<T>
): Promise<T> {
  const { operation, requestId, signal } = options;
  const deadline = Math.min(Date.now() + options.deadlineMs, options.deadlineAt ?? Infinity);
  const minAttemptMs = options.deadlineAt === undefined ? 0 : MIN_ROUTE_ATTEMPT_MS;
  const seen = new Set<string>();
  const models = [options.preferredModel, ...GEMINI_CONFIG.fallbackModels].filter(model => {
    const identifier = model.replace(/^models\//, "");
    if (seen.has(identifier)) return false;
    seen.add(identifier);
    return true;
  }).slice(0, GEMINI_CONFIG.retry.maxModels);
  let requests = 0;
  let lastFailure: FailureKind = "model";

  for (const [modelIndex, model] of models.entries()) {
    const { maxAttempts, maxRequests, baseDelayMs, maxDelayMs } = GEMINI_CONFIG.retry;
    for (let attempt = 1; attempt <= maxAttempts && requests < maxRequests; attempt++) {
      throwIfGeminiCancelled(signal);
      const startMs = Date.now();
      if (startMs >= deadline || deadline - startMs < minAttemptMs) throw serviceError("timeout");

      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal?.addEventListener("abort", cancel, { once: true });
      let committed = false;
      let timedOut = false;
      const timeout = () => {
        timedOut = true;
        controller.abort();
      };
      let timer = setTimeout(timeout, Math.min(options.attemptTimeoutMs, deadline - startMs));
      const fields = { requestId, model, attempt };
      requests++;
      logger.info(operation, { ...fields, status: "started" });
      let failure: Failure;
      try {
        const value = await invoke({
          model,
          signal: controller.signal,
          commitOutput() {
            if (committed) return;
            committed = true;
            clearTimeout(timer);
            timer = setTimeout(timeout, Math.max(0, deadline - Date.now()));
          },
        });
        controller.signal.throwIfAborted();
        if (Date.now() >= deadline) throw serviceError("timeout");
        return value;
      } catch (error) {
        failure = signal?.aborted ? { kind: "cancelled" }
          : timedOut || Date.now() >= deadline ? { kind: "timeout" }
          : classify(error);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        controller.abort();
      }

      lastFailure = failure.kind;
      const action = failures[failure.kind].action;
      const delay = Math.max(failure.retryAfterMs ?? 0,
        baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 350));
      const remainingMs = deadline - Date.now();
      const canWait = delay <= maxDelayMs && delay < remainingMs && delay + minAttemptMs <= remainingMs;
      const remainingModels = models.length - modelIndex - 1;
      const canRetry = !committed && action === "retry" && attempt < maxAttempts &&
        requests + remainingModels < maxRequests && canWait;
      const canFallback = !committed && action !== "stop" && remainingMs >= minAttemptMs &&
        modelIndex < models.length - 1 &&
        requests < maxRequests && (failure.kind !== "rate" || canWait);
      logger.warn(operation, {
        ...fields,
        durationMs: Date.now() - startMs,
        status: canRetry ? "retry" : canFallback ? "fallback" : "error",
        metadata: { classification: failure.kind, httpStatus: failure.httpStatus,
          backoffMs: canRetry || (canFallback && failure.kind === "rate") ? delay : undefined },
      });
      if (!canRetry && !canFallback) throw serviceError(failure.kind);
      if (canRetry || failure.kind === "rate") await waitForRetry(delay, signal);
      if (!canRetry) break;
    }
  }
  throw serviceError(lastFailure);
}
