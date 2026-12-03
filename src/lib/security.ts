import "server-only";
import crypto from "node:crypto";
import { CLOUD_CONFIG, UPLOAD_CONFIG } from "@/config";
import { AppOriginConfigError, getApplicationOrigin, isLoopbackHost } from "@/lib/app-origin";
import { getConfiguredSessionSeed } from "@/lib/auth/crypto";
import {
  decodedBase64Bytes,
  fileLimit,
  fileLimitMessage,
  formatUploadBytes,
  isPlainText,
  mediaSignature,
} from "@/lib/assessments/upload-policy";
import {
  DatabaseConfigError,
  getDatabaseAdapter,
  type RateLimitConsumptionResult,
} from "@/lib/db/adapter";

/**
 * Security, CSRF origin verification, distributed rate limiting, payload size enforcement,
 * input sanitization, and AES-256-GCM server grading vault utilities.
 * Ensures answer keys & rubrics remain sealed server-side across stateless Cloud Run & Vercel instances.
 */

export class CsrfValidationError extends Error {
  constructor(
    message = "Cross-site request blocked for security.",
    public readonly statusCode = 403,
    public readonly code = "CSRF_REJECTED"
  ) {
    super(message);
    this.name = "CsrfValidationError";
  }
}

export class PayloadTooLargeError extends Error {
  public readonly statusCode = 413;
  public readonly code = "PAYLOAD_TOO_LARGE";
  constructor(message: string) {
    super(message);
    this.name = "PayloadTooLargeError";
  }
}

interface RateBucket {
  timestamps: number[];
}

const rateBuckets = new Map<string, RateBucket>();

/**
 * In-memory limiter for isolated local callers. HTTP routes use the distributed adapter.
 */
export function checkRateLimit(
  clientKey: string,
  limitPerMinute: number = CLOUD_CONFIG.rateLimitPerMinute
): RateLimitConsumptionResult {
  const now = Date.now();
  const windowMs = 60_000;
  const bucket = rateBuckets.get(clientKey) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < windowMs);

  if (bucket.timestamps.length >= limitPerMinute) {
    const oldest = bucket.timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    rateBuckets.set(clientKey, bucket);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  bucket.timestamps.push(now);
  rateBuckets.set(clientKey, bucket);

  if (rateBuckets.size > 2000) {
    for (const [k, b] of rateBuckets.entries()) {
      if (b.timestamps.every((ts) => now - ts >= windowMs)) {
        rateBuckets.delete(k);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, limitPerMinute - bucket.timestamps.length),
    retryAfterSeconds: 0,
  };
}

/**
 * Distributed database-backed rate limiter shared across Cloud Run & Vercel instances.
 */
export async function enforceDistributedRateLimit(
  bucketKey: string,
  limitPerMinute: number = CLOUD_CONFIG.rateLimitPerMinute,
  windowSeconds = 60
): Promise<RateLimitConsumptionResult> {
  try {
    const db = getDatabaseAdapter();
    const result = await db.consumeRateLimit({
      bucketKey,
      limit: limitPerMinute,
      windowSeconds,
    });
    const globalLimit = process.env.AI_GLOBAL_REQUESTS_PER_MINUTE?.trim();
    if (!result.allowed || !bucketKey.startsWith("ai_") || !globalLimit) return result;
    const limit = Number(globalLimit);
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new DatabaseConfigError("The global AI request limit is invalid.");
    }
    const global = await db.consumeRateLimit({ bucketKey: "ai_global", limit, windowSeconds });
    return global.allowed ? result : global;
  } catch (err) {
    if (err instanceof DatabaseConfigError) {
      throw err;
    }
    throw new DatabaseConfigError("Request limits are temporarily unavailable. Please try again.");
  }
}

/**
 * Protects cookie-authenticated state-changing endpoints (`POST`, `PUT`, `PATCH`, `DELETE`)
 * against Cross-Site Request Forgery (CSRF) using Fetch Metadata (`Sec-Fetch-Site`) and
 * strict `Origin` / `Referer` host verification.
 */
export function verifyCsrfOrigin(request: Request): void {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return;
  }

  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    throw new CsrfValidationError(
      "Cross-site state-changing request rejected for security."
    );
  }

  const originHeader = request.headers.get("origin")?.trim();
  const referer = request.headers.get("referer")?.trim();
  let configuredOrigin: string;
  try {
    configuredOrigin = getApplicationOrigin();
  } catch (err) {
    if (err instanceof AppOriginConfigError) {
      throw new CsrfValidationError(err.message, 503, "APP_ORIGIN_UNAVAILABLE");
    }
    throw err;
  }
  const supplied = originHeader || referer;
  if (!supplied) {
    if (secFetchSite === "same-site") throw new CsrfValidationError();
    return;
  }
  let candidate: URL;
  try {
    candidate = new URL(supplied);
  } catch {
    throw new CsrfValidationError("Malformed Origin or Referer header.");
  }
  if (originHeader && originHeader !== candidate.origin) throw new CsrfValidationError("Malformed Origin header.");
  if (candidate.origin === configuredOrigin) return;
  if (process.env.NODE_ENV !== "production" && process.env.VERCEL_ENV !== "preview" &&
      isLoopbackHost(candidate.hostname) && candidate.origin === new URL(request.url).origin) {
    return;
  }
  throw new CsrfValidationError("Request Origin does not match application origin.");
}

/**
 * Reads and parses a JSON request body while strictly enforcing platform-aware serialized
 * payload size limits (`4.35 MB` on Vercel Serverless, `28 MB` on Cloud Run).
 */
export async function readValidatedJsonBody<T = Record<string, unknown>>(
  request: Request,
  maxBytes: number = UPLOAD_CONFIG.maxSerializedRequestBytes
): Promise<T> {
  const tooLarge = () => new PayloadTooLargeError(
    `Request payload exceeds the ${formatUploadBytes(maxBytes)} limit. Reduce the size of the attached files and try again.`
  );
  if (Number(request.headers.get("content-length")) > maxBytes) throw tooLarge();

  let rawText = "";
  let actualBytes = 0;
  const reader = request.body?.getReader();
  if (reader) {
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        actualBytes += value.byteLength;
        if (actualBytes > maxBytes) {
          void reader.cancel().catch(() => {});
          throw tooLarge();
        }
        rawText += decoder.decode(value, { stream: true });
      }
      rawText += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  }

  if (!rawText.trim()) {
    return {} as T;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new SyntaxError("Invalid JSON request body.");
  }
  // Limit validation work separately from wire size. Base64 and long text are scalar values.
  const pending: { value: unknown; depth: number }[] = [{ value: parsed, depth: 0 }];
  let remaining = 50_000;
  while (pending.length) {
    const current = pending.pop()!;
    if (typeof current.value !== "object" || current.value === null) continue;
    const width = Array.isArray(current.value)
      ? current.value.length
      : Object.keys(current.value).length;
    remaining -= width;
    if (width > 2048 || remaining < 0 || current.depth >= 32) {
      throw new PayloadTooLargeError("The request contains too many nested fields or items.");
    }
    for (const value of Object.values(current.value)) {
      if (typeof value === "object" && value !== null) pending.push({ value, depth: current.depth + 1 });
    }
  }
  return parsed as T;
}

/**
 * Sanitizes untrusted user text or document excerpts to neutralize control characters
 * and wrap content safely against prompt injection.
 */
export function sanitizeUserText(input: string, maxLength = 40_000): string {
  return input
    .replace(/\u0000/g, "")
    .replace(/<\/?untrusted_learning_material>/gi, "[material_tag]")
    .replace(/<\/?untrusted_student_response>/gi, "[response_tag]")
    .trim()
    .slice(0, maxLength);
}

/**
 * Validates uploaded base64 media metadata (MIME type and byte size) before sending to Gemini.
 */
export function validateUploadedFile(params: {
  mimeType: string;
  base64Data: string;
  fileName?: string;
  mode?: "document" | "handwritten";
}): { valid: true; byteLength: number; base64Data: string; plainText?: string; error?: never }
  | { valid: false; byteLength: number; error: string } {
  const allowedList: readonly string[] =
    params.mode === "handwritten"
      ? UPLOAD_CONFIG.allowedHandwrittenMimeTypes
      : UPLOAD_CONFIG.allowedDocumentMimeTypes;

  if (!allowedList.includes(params.mimeType)) {
    return {
      valid: false,
      byteLength: 0,
      error: `Unsupported file type. Supported formats: ${allowedList.join(", ")}.`,
    };
  }

  const invalidEncoding = () => ({
    valid: false as const,
    byteLength: 0,
    error: "Invalid or corrupted file encoding. Please choose the file again.",
  });
  const data = params.base64Data.trim();
  const prefix = `data:${params.mimeType};base64,`;
  const base64Data = (data.startsWith(prefix) ? data.slice(prefix.length) : data)
    .replace(/[\r\n]/g, "");
  if (!base64Data) {
    return {
      valid: false,
      byteLength: 0,
      error: "The uploaded file is empty.",
    };
  }

  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  if (base64Data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64Data)) {
    return invalidEncoding();
  }
  const byteLength = decodedBase64Bytes(base64Data);
  if ((base64Data.endsWith("==") && (alphabet.indexOf(base64Data.at(-3)!) & 15)) ||
      (base64Data.endsWith("=") && !base64Data.endsWith("==") &&
        (alphabet.indexOf(base64Data.at(-2)!) & 3))) {
    return invalidEncoding();
  }

  const maxAllowedBytes = fileLimit(UPLOAD_CONFIG.limits, params.mode ?? "document");
  if (byteLength > maxAllowedBytes) {
    return {
      valid: false,
      byteLength,
      error: fileLimitMessage(params.mimeType, maxAllowedBytes),
    };
  }

  const signature = mediaSignature(Buffer.from(base64Data.slice(0, 16), "base64"));
  if (signature === params.mimeType) return { valid: true, byteLength, base64Data };

  if (params.mimeType === "text/plain" && !signature) {
    try {
      const plainText = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(base64Data, "base64"));
      if (isPlainText(plainText)) {
        return { valid: true, byteLength, base64Data, plainText };
      }
    } catch {
      // Invalid UTF-8 is not supported as plain text.
    }
  }
  return { valid: false, byteLength, error: "The file contents do not match the selected format. Choose a valid file." };
}

/**
 * Derives a deterministic 256-bit key from the environment's session secret.
 */
function getServerVaultKey(): Buffer {
  const seed =
    getConfiguredSessionSeed() ||
    process.env.GEMINI_API_KEY?.trim() ||
    "unitest-local-dev-ephemeral-vault-seed-v2";
  return crypto.createHash("sha256").update(`unitest-vault::${seed}`).digest();
}

/**
 * Seals sensitive server-only grading metadata (answer keys, rubrics) with AES-256-GCM
 * so the browser cannot read answers while stateless Cloud Run instances can verify and unseal them.
 */
export function sealServerPayload<T>(payload: T): string {
  const key = getServerVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const json = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(json, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${authTag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

/**
 * Unseals and authenticates a previously sealed AES-256-GCM server payload.
 */
export function unsealServerPayload<T>(token: string): T | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [ivB64, tagB64, encB64] = parts;
    if (!ivB64 || !tagB64 || !encB64) return null;
    const key = getServerVaultKey();
    const iv = Buffer.from(ivB64, "base64url");
    const authTag = Buffer.from(tagB64, "base64url");
    const encrypted = Buffer.from(encB64, "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    return JSON.parse(decrypted) as T;
  } catch {
    return null;
  }
}
