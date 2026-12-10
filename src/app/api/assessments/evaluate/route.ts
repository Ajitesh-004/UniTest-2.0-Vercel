import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { requireProtectedGeminiActor } from "@/lib/gemini/access";
import { readOwnedGradingVault } from "@/lib/assessments/grading-vault";
import { DatabaseConfigError, EvaluationAlreadySavedError } from "@/lib/db/adapter";
import {
  ClientValidationError,
  GeminiConfigError,
  GeminiServiceError,
} from "@/lib/gemini/client";
import { evaluateSubmissionAndPlanAdaptiveLoop } from "@/lib/gemini/evaluator-and-planner";
import { createGeminiRouteDeadline, throwIfGeminiCancelled } from "@/lib/gemini/reliability";
import {
  EvaluationRequestSchema,
  type Assessment,
} from "@/lib/schemas";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  validateUploadedFile,
  verifyCsrfOrigin,
} from "@/lib/security";
import { logger } from "@/lib/logger";
import { workspaceRepository } from "@/lib/storage/repository";

export const runtime = "nodejs";
export const maxDuration = 150;

function completedAttempt(result: import("@/lib/schemas").AssessmentResult) {
  return NextResponse.json({
    error: "This assessment attempt has already been completed. Use 'Retake Assessment' to begin a separate attempt.",
    code: "ALREADY_COMPLETED",
    resultId: result.id,
    result,
  }, { status: 409 });
}

export async function POST(request: Request) {
  const deadlineAt = createGeminiRouteDeadline(maxDuration, 25);
  let lockedWorkspaceId: string | null = null;
  let lockedAssessmentId: string | null = null;
  const lockedAt = new Date().toISOString();

  try {
    verifyCsrfOrigin(request);
    // Require authenticated AND email-verified user BEFORE evaluating or calling Gemini
    const user = await requireVerifiedUser();
    requireProtectedGeminiActor(request, user);
    const workspaceId = `user:${user.uid}`;
    const rate = await enforceDistributedRateLimit(
      `ai_eval:${user.uid}`,
      RATE_LIMIT_CONFIG.aiEvaluatePerMinute
    );

    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Rate limit exceeded. Please wait ${rate.retryAfterSeconds}s before submitting.`,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    const body = await readValidatedJsonBody<Record<string, unknown>>(request);
    const parsed = EvaluationRequestSchema.parse(body);

    const isPreview = user.role === "teacher";
    if (isPreview !== parsed.isPreview) {
      return NextResponse.json(
        {
          error: isPreview
            ? "Teacher accounts can only submit assessments in 'Preview as Student' mode."
            : "Student accounts cannot submit preview assessments.",
        },
        { status: 403 }
      );
    }

    const attachedQuestionIds = new Set<string>();
    const seenQuestionIds = new Set<string>();
    for (const answer of parsed.answers) {
      if (seenQuestionIds.has(answer.questionId) &&
          (answer.handwrittenImage || attachedQuestionIds.has(answer.questionId))) {
        throw new ClientValidationError("Submit one answer attachment per question.");
      }
      seenQuestionIds.add(answer.questionId);
      if (!answer.handwrittenImage) continue;

      const file = validateUploadedFile({ ...answer.handwrittenImage, mode: "handwritten" });
      if (!file.valid) throw new ClientValidationError(file.error);
      answer.handwrittenImage.base64Data = file.base64Data;
      attachedQuestionIds.add(answer.questionId);
    }

    const findAssessment = async (): Promise<Assessment | null> => {
      const saved = await workspaceRepository.getAssessment(workspaceId, parsed.assessmentId);
      if (saved) {
        return saved.mode !== "educator" && Boolean(saved.isPreview) === isPreview ? saved : null;
      }
      return parsed.sealedGradingVault
        ? readOwnedGradingVault(parsed.sealedGradingVault, parsed.assessmentId, user.uid, isPreview)
        : null;
    };

    const assessmentNotFound = () => NextResponse.json(
      { error: "Assessment grading session could not be located or verified. Please generate a fresh assessment." },
      { status: 404 }
    );
    let assessmentWithImages: Assessment | null = null;
    if (attachedQuestionIds.size > 0) {
      assessmentWithImages = await findAssessment();
      if (!assessmentWithImages) return assessmentNotFound();
      const subjectiveIds = new Set(
        assessmentWithImages.questions
          .filter(({ type }) => type !== "mcq" && type !== "true_false")
          .map(({ id }) => id)
      );
      if ([...attachedQuestionIds].some((id) => !subjectiveIds.has(id))) {
        throw new ClientValidationError("Attach images only to written questions in this assessment.");
      }
    }

    // 1. Durable database-backed evaluation concurrency lock across Cloud Run / Vercel instances
    const lockAcquired = await workspaceRepository.acquireEvaluationLock(
      workspaceId,
      parsed.assessmentId,
      180,
      lockedAt
    );
    if (!lockAcquired) {
      return NextResponse.json(
        {
          error:
            "This assessment is already being evaluated. Please wait for grading to finish.",
          code: "EVALUATION_IN_PROGRESS",
        },
        { status: 409 }
      );
    }
    lockedWorkspaceId = workspaceId;
    lockedAssessmentId = parsed.assessmentId;

    // 2. Enforce idempotent lifecycle rules: block re-grading of already completed attempts
    if (!isPreview) {
      const existingResult =
        await workspaceRepository.findCompletedResultForAssessment(
          workspaceId,
          parsed.assessmentId
        );
      if (existingResult) {
        return completedAttempt(existingResult);
      }
    }

    // 3. Resolve full assessment from server workspace or unseal stateless grading vault
    const fullAssessment = assessmentWithImages ?? await findAssessment();

    if (
      fullAssessment &&
      !isPreview &&
      (fullAssessment.lifecycleStatus === "completed" ||
        fullAssessment.lifecycleStatus === "abandoned")
    ) {
      return NextResponse.json(
        {
          error: `Assessment cannot be submitted in "${fullAssessment.lifecycleStatus}" state. Start a new retake attempt instead.`,
          code: "INVALID_LIFECYCLE_STATE",
          resultId: fullAssessment.completedResultId ?? null,
        },
        { status: 409 }
      );
    }

    if (!fullAssessment) return assessmentNotFound();

    throwIfGeminiCancelled(request.signal, deadlineAt);
    let result;
    try {
      if (!isPreview) {
        const updated = await workspaceRepository.updateAssessmentLifecycle(
          workspaceId,
          fullAssessment.id,
          "evaluating",
          { lastEvaluationError: null }
        );
        if (updated && updated.lifecycleStatus !== "evaluating") {
          return NextResponse.json({ error: "This assessment can no longer be submitted.", code: "INVALID_LIFECYCLE_STATE" }, { status: 409 });
        }
      }

      // Resolve the baseline and run both evaluation stages within one deadline.
      const ws = await workspaceRepository.getWorkspace(workspaceId);
      result = await evaluateSubmissionAndPlanAdaptiveLoop({
        assessment: fullAssessment,
        answers: parsed.answers,
        durationTakenSeconds: parsed.durationTakenSeconds,
        existingMasteryProfile: ws.masteryProfile,
      }, request.signal, deadlineAt);
      throwIfGeminiCancelled(request.signal, deadlineAt);
    } catch (evalErr) {
      // Mark evaluation_failed so learner can retry grading without losing their attempt!
      if (!isPreview) {
        try {
          await workspaceRepository.updateAssessmentLifecycle(
            workspaceId,
            fullAssessment.id,
            "evaluation_failed",
            {
              lastEvaluationError:
                evalErr instanceof GeminiServiceError || evalErr instanceof DatabaseConfigError
                  ? evalErr.message
                  : "Evaluation failed. Please try again.",
            }
          );
        } catch {
          logger.error("assessment.evaluation_state_update_failed", { status: "error" });
        }
      }
      throw evalErr;
    }

    result.attemptNumber = fullAssessment.attemptNumber ?? 1;
    result.isPreview = isPreview;
    result.ownerUserId = user.uid;
    result.classroomContext = !isPreview && fullAssessment.mode === "student"
      ? fullAssessment.classroomContext
      : undefined;
    result.sharedWithClassroom = Boolean(result.classroomContext);

    // 6. Persist evaluation result & mark assessment "completed" (skip for Educator Preview runs)
    if (!result.isPreview) {
      await workspaceRepository.saveEvaluationResult(
        workspaceId,
        fullAssessment,
        result,
        result.updatedMasteryProfile
      );
    }

    return NextResponse.json({ result }, { status: 200 });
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
    if (err instanceof EvaluationAlreadySavedError) return completedAttempt(err.result);
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: `Invalid submission payload: ${err.issues[0]?.message ?? ""}` },
        { status: 400 }
      );
    }
    if (err instanceof ClientValidationError) {
      return NextResponse.json({ error: err.message, code: "INVALID_ATTACHMENT" }, { status: err.statusCode });
    }
    if (err instanceof GeminiConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof GeminiServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      {
        error: "Failed to evaluate submission. Please retry.",
      },
      { status: 500 }
    );
  } finally {
    if (lockedWorkspaceId && lockedAssessmentId) {
      try {
        await workspaceRepository.releaseEvaluationLock(lockedWorkspaceId, lockedAssessmentId, lockedAt);
      } catch {
        logger.error("assessment.evaluation_lock_release_failed", { status: "error" });
      }
    }
  }
}
