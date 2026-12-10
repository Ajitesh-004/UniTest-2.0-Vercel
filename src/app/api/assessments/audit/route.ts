import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { requireProtectedGeminiActor } from "@/lib/gemini/access";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { ClientValidationError, GeminiConfigError, GeminiServiceError } from "@/lib/gemini/client";
import { auditAssessmentQualityWithGemini } from "@/lib/gemini/quality-auditor";
import { createGeminiRouteDeadline, throwIfGeminiCancelled } from "@/lib/gemini/reliability";
import { AssessmentSchema } from "@/lib/schemas";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";

export const runtime = "nodejs";
export const maxDuration = 90;

export async function POST(request: Request) {
  const deadlineAt = createGeminiRouteDeadline(maxDuration, 15);
  try {
    verifyCsrfOrigin(request);
    const user = await requireVerifiedUser(["teacher"]);
    requireProtectedGeminiActor(request, user);
    const rate = await enforceDistributedRateLimit(
      `ai_audit:${user.uid}`,
      RATE_LIMIT_CONFIG.aiAuditPerMinute
    );

    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Rate limit exceeded. Retry in ${rate.retryAfterSeconds}s.` },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    const body = await readValidatedJsonBody<Record<string, unknown>>(
      request,
      512 * 1024
    );
    const assessment = AssessmentSchema.parse(body?.assessment ?? body);

    const { report, modelUsed } = await auditAssessmentQualityWithGemini(assessment, request.signal, deadlineAt);
    throwIfGeminiCancelled(request.signal, deadlineAt);
    return NextResponse.json({ report, modelUsed }, { status: 200 });
  } catch (err) {
    if (err instanceof CsrfValidationError || err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof AuthError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof DatabaseConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: `Invalid paper payload for audit: ${err.issues[0]?.message ?? ""}` },
        { status: 400 }
      );
    }
    if (err instanceof ClientValidationError || err instanceof GeminiConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof GeminiServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: "Failed to run quality audit." },
      { status: 500 }
    );
  }
}
