import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { requireProtectedGeminiActor } from "@/lib/gemini/access";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { ClientValidationError, GeminiConfigError, GeminiServiceError } from "@/lib/gemini/client";
import { generateAssessmentWithGemini } from "@/lib/gemini/question-generator";
import { createGeminiRouteDeadline, throwIfGeminiCancelled } from "@/lib/gemini/reliability";
import { buildAdaptiveTargets } from "@/lib/mastery/engine";
import {
  AssessmentQuestionTypesSchema,
  ClientSafeQuestionSchema,
  ConceptMasteryRecordSchema,
  QUESTION_COUNT_FOR_TYPES,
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

const AdaptiveNextRequestSchema = z.object({
  previousAssessmentId: z.string().optional(),
  subject: z.string().min(1).default("General Studies"),
  academicLevel: z.string().min(1).default("Undergraduate"),
  materialSummary: z.string().optional(),
  sourceTextExcerpt: z.string().optional(),
  questionCount: z.number().int().min(3).max(15).default(5),
  durationMinutes: z.number().int().min(5).max(120).default(15),
  questionTypes: AssessmentQuestionTypesSchema.prefault(["mcq", "short_answer", "application"]),
  masteryProfile: z.array(ConceptMasteryRecordSchema).default([]),
  avoidQuestionTexts: z.array(z.string()).default([]),
}).refine(({ questionCount, questionTypes }) => questionCount >= questionTypes.length, {
  path: ["questionCount"],
  message: QUESTION_COUNT_FOR_TYPES,
});

export async function POST(request: Request) {
  const deadlineAt = createGeminiRouteDeadline(maxDuration, 20);
  try {
    verifyCsrfOrigin(request);
    const user = await requireVerifiedUser(["student"]);
    requireProtectedGeminiActor(request, user);
    const workspaceId = `user:${user.uid}`;
    const rate = await enforceDistributedRateLimit(
      `ai_adaptive:${user.uid}`,
      RATE_LIMIT_CONFIG.aiAdaptivePerMinute
    );

    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Rate limit exceeded. Please wait ${rate.retryAfterSeconds}s.`,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    const body = await readValidatedJsonBody(request, 256 * 1024);
    const parsed = AdaptiveNextRequestSchema.parse(body);

    const ws = await workspaceRepository.getWorkspace(workspaceId);
    const activeProfile =
      parsed.masteryProfile.length > 0 ? parsed.masteryProfile : ws.masteryProfile;

    if (activeProfile.length === 0) {
      return NextResponse.json(
        {
          error:
            "Complete at least one initial diagnostic assessment so the Adaptive Learning Agent has concept evidence to target.",
        },
        { status: 400 }
      );
    }

    // Deterministically compute highest-priority concept targets, misconceptions, and cognitive complexity
    const adaptiveTargets = buildAdaptiveTargets(activeProfile, 5);
    const targetBlooms = Array.from(new Set(adaptiveTargets.map((t) => t.targetBloom)));
    const topicList = adaptiveTargets.map((t) => t.concept).join(", ");

    const { assessment, modelUsed } = await generateAssessmentWithGemini({
      mode: "adaptive",
      examTitle: `Adaptive Follow-Up: ${parsed.subject}`,
      topic: `Targeted mastery reinforcement on: ${topicList}`,
      sourceText: parsed.sourceTextExcerpt || parsed.materialSummary,
      subject: parsed.subject,
      academicLevel: parsed.academicLevel,
      questionCount: parsed.questionCount,
      durationMinutes: parsed.durationMinutes,
      questionTypes: parsed.questionTypes,
      difficultyFocus: "balanced",
      bloomLevels: targetBlooms.length > 0 ? targetBlooms : ["apply", "analyze"],
      parentAssessmentId: parsed.previousAssessmentId,
      adaptiveTargets,
      avoidQuestionTexts: parsed.avoidQuestionTexts,
      sharedWithClassroom: false,
    }, request.signal, deadlineAt);
    throwIfGeminiCancelled(request.signal, deadlineAt);
    assessment.ownerUserId = user.uid;

    await workspaceRepository.saveAssessment(workspaceId, assessment);

    const safeQuestions = assessment.questions.map((q) =>
      ClientSafeQuestionSchema.parse(q)
    );
    const sealedGradingVault = sealServerPayload(assessment);

    const clientPayload: ClientAssessmentPayload = {
      ...assessment,
      questions: safeQuestions,
      sealedGradingVault,
    };

    return NextResponse.json(
      {
        assessment: clientPayload,
        adaptiveTargets,
        modelUsed,
      },
      { status: 200 }
    );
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
        { error: `Invalid adaptive request: ${err.issues[0]?.message ?? ""}` },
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
      {
        error:
          "Failed to generate adaptive follow-up assessment.",
      },
      { status: 500 }
    );
  }
}
