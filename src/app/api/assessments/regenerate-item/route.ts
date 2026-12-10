import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { requireProtectedGeminiActor } from "@/lib/gemini/access";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { ClientValidationError, GeminiConfigError, GeminiServiceError } from "@/lib/gemini/client";
import { regenerateSingleQuestionWithGemini } from "@/lib/gemini/question-generator";
import { createGeminiRouteDeadline, throwIfGeminiCancelled } from "@/lib/gemini/reliability";
import {
  BloomLevelSchema,
  DifficultyLevelSchema,
  QuestionSchema,
  QuestionTypeSchema,
} from "@/lib/schemas";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";

export const runtime = "nodejs";
export const maxDuration = 75;

const RegenerateItemSchema = z.object({
  subject: z.string().min(1),
  academicLevel: z.string().min(1),
  materialSummary: z.string().default(""),
  currentQuestion: QuestionSchema,
  desiredType: QuestionTypeSchema.optional(),
  desiredBloom: BloomLevelSchema.optional(),
  desiredDifficulty: DifficultyLevelSchema.optional(),
  educatorInstruction: z.string().max(400).optional(),
});

export async function POST(request: Request) {
  const deadlineAt = createGeminiRouteDeadline(maxDuration, 10);
  try {
    verifyCsrfOrigin(request);
    const user = await requireVerifiedUser(["teacher"]);
    requireProtectedGeminiActor(request, user);
    const rate = await enforceDistributedRateLimit(
      `ai_regen:${user.uid}`,
      RATE_LIMIT_CONFIG.aiRegeneratePerMinute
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
    const parsed = RegenerateItemSchema.parse(body);

    const { question, modelUsed } = await regenerateSingleQuestionWithGemini(parsed, request.signal, deadlineAt);
    throwIfGeminiCancelled(request.signal, deadlineAt);
    return NextResponse.json({ question, modelUsed }, { status: 200 });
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
        { error: `Invalid question regeneration payload: ${err.issues[0]?.message ?? ""}` },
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
      { error: "Failed to regenerate question." },
      { status: 500 }
    );
  }
}
