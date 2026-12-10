import { NextResponse } from "next/server";
import { authorizeClassroomAssessment } from "@/lib/classrooms/service";
import { ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { requireProtectedGeminiActor } from "@/lib/gemini/access";
import { DatabaseConfigError } from "@/lib/db/adapter";
import {
  ClientValidationError,
  GeminiConfigError,
  GeminiServiceError,
} from "@/lib/gemini/client";
import { generateAssessmentWithGemini } from "@/lib/gemini/question-generator";
import { createGeminiRouteDeadline, throwIfGeminiCancelled } from "@/lib/gemini/reliability";
import { registerExtractedConcepts } from "@/lib/mastery/engine";
import {
  ClientSafeQuestionSchema,
  GenerationRequestSchema,
  type ClientAssessmentPayload,
} from "@/lib/schemas";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  sealServerPayload,
  verifyCsrfOrigin,
} from "@/lib/security";
import { workspaceRepository } from "@/lib/storage/repository";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(request: Request) {
  const deadlineAt = createGeminiRouteDeadline(maxDuration, 20);
  try {
    verifyCsrfOrigin(request);
    // Require authenticated AND email-verified user BEFORE reading large bodies or invoking Gemini
    const user = await requireVerifiedUser();
    requireProtectedGeminiActor(request, user);
    const workspaceId = `user:${user.uid}`;
    const rate = await enforceDistributedRateLimit(
      `ai_gen:${user.uid}`,
      RATE_LIMIT_CONFIG.aiGeneratePerMinute
    );

    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Rate limit exceeded. Please wait ${rate.retryAfterSeconds}s before generating another assessment.`,
        },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
      );
    }

    const body = await readValidatedJsonBody<Record<string, unknown>>(request);
    const parsedRequest = GenerationRequestSchema.parse(body);

    // Enforce strict server-side RBAC between Teacher and Student modes
    if (parsedRequest.mode === "educator") {
      if (user.role !== "teacher") {
        return NextResponse.json(
          { error: "Access denied. Only Teacher accounts can generate Educator Question Papers." },
          { status: 403 }
        );
      }
    } else {
      if (user.role !== "student") {
        return NextResponse.json(
          { error: "Access denied. Teacher accounts should use Educator Blueprint Studio or Preview as Student." },
          { status: 403 }
        );
      }
    }

    if (parsedRequest.classroomId && parsedRequest.mode !== "student") {
      throw new ClientValidationError("Start classroom practice in student mode.");
    }
    const classroomContext = parsedRequest.classroomId
      ? await authorizeClassroomAssessment(user, parsedRequest.classroomId)
      : undefined;
    parsedRequest.classroomId = classroomContext?.classroomId;
    parsedRequest.sharedWithClassroom = Boolean(classroomContext);
    const { assessment, modelUsed } = await generateAssessmentWithGemini(parsedRequest, request.signal, deadlineAt);
    assessment.ownerUserId = user.uid;
    assessment.classroomContext = classroomContext;

    // Persist full assessment server-side & register extracted concepts as "unassessed" if new
    const ws = await workspaceRepository.getWorkspace(workspaceId);
    const nextMastery = registerExtractedConcepts({
      existingProfile: ws.masteryProfile,
      extractedConcepts: assessment.extractedConcepts,
      subject: assessment.subject,
    });
    throwIfGeminiCancelled(request.signal, deadlineAt);
    await workspaceRepository.saveAssessment(workspaceId, assessment);
    if (assessment.mode !== "educator") {
      await getDatabaseAdapterSaveMastery(workspaceId, nextMastery, ws);
    }

    // Educator mode legitimately inspects answer keys, explanations & rubrics for editing/approval
    if (assessment.mode === "educator") {
      return NextResponse.json({ assessment, modelUsed }, { status: 200 });
    }

    // Student & Adaptive assessment modes: keep correct answers and rubrics strictly server-side!
    const safeQuestions = assessment.questions.map((q) =>
      ClientSafeQuestionSchema.parse(q)
    );
    const sealedGradingVault = sealServerPayload(assessment);

    const clientPayload: ClientAssessmentPayload = {
      ...assessment,
      questions: safeQuestions,
      sealedGradingVault,
    };

    return NextResponse.json({ assessment: clientPayload, modelUsed }, { status: 200 });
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
        {
          error: `Invalid assessment configuration: ${
            err.issues[0]?.message ?? "Check form inputs."
          }`,
        },
        { status: 400 }
      );
    }
    if (err instanceof ClientValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof GeminiConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof GeminiServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      {
        error:
          "Failed to generate assessment. Please try again.",
      },
      { status: 500 }
    );
  }
}

async function getDatabaseAdapterSaveMastery(
  workspaceId: string,
  nextMastery: ReturnType<typeof registerExtractedConcepts>,
  ws: Awaited<ReturnType<typeof workspaceRepository.getWorkspace>>
) {
  if (nextMastery.length !== ws.masteryProfile.length) {
    await workspaceRepository.persistWorkspace(workspaceId, {
      ...ws,
      updatedAt: new Date().toISOString(),
      assessments: [],
      masteryProfile: nextMastery,
    });
  }
}
