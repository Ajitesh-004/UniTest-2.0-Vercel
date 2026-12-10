import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { requireProtectedGeminiActor } from "@/lib/gemini/access";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { ClientValidationError, GeminiConfigError, GeminiServiceError } from "@/lib/gemini/client";
import { generateContextualTutorReply } from "@/lib/gemini/tutor";
import { createGeminiRouteDeadline, throwIfGeminiCancelled } from "@/lib/gemini/reliability";
import { TutorRequestSchema } from "@/lib/schemas";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";

export const runtime = "nodejs";
export const maxDuration = 75;

export async function POST(request: Request) {
  const deadlineAt = createGeminiRouteDeadline(maxDuration, 10);
  try {
    verifyCsrfOrigin(request);
    const user = await requireVerifiedUser(["student"]);
    requireProtectedGeminiActor(request, user);
    const rate = await enforceDistributedRateLimit(
      `ai_tutor:${user.uid}`,
      RATE_LIMIT_CONFIG.aiTutorPerMinute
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

    const body = await readValidatedJsonBody(request, 256 * 1024);
    const parsed = TutorRequestSchema.parse(body);

    const response = await generateContextualTutorReply(parsed, request.signal, deadlineAt);
    throwIfGeminiCancelled(request.signal, deadlineAt);
    return NextResponse.json(response, { status: 200 });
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
        { error: `Invalid tutor message: ${err.issues[0]?.message ?? ""}` },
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
      { error: "Tutor service unavailable." },
      { status: 500 }
    );
  }
}
