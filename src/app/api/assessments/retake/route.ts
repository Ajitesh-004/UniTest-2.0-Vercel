import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { readOwnedGradingVault } from "@/lib/assessments/grading-vault";
import { DatabaseConfigError } from "@/lib/db/adapter";
import {
  ClientSafeQuestionSchema,
  type Assessment,
  type ClientAssessmentPayload,
} from "@/lib/schemas";
import {
  CsrfValidationError,
  PayloadTooLargeError,
  readValidatedJsonBody,
  sealServerPayload,
  verifyCsrfOrigin,
} from "@/lib/security";
import { workspaceRepository } from "@/lib/storage/repository";
import { createId } from "@/lib/utils";

export const runtime = "nodejs";

const RetakeRequestSchema = z.object({
  assessmentId: z.string().min(1),
  sealedGradingVault: z.string().optional(),
});

/**
 * Clones a completed or previous assessment into a brand-new separate attempt
 * with a fresh assessmentId, incremented attemptNumber, and "ready" status,
 * preserving all previous assessment results in history.
 */
export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const user = await requireVerifiedUser(["student"]);
    const workspaceId = `user:${user.uid}`;
    const body = await readValidatedJsonBody(request, 512 * 1024);
    const parsed = RetakeRequestSchema.parse(body);

    const ws = await workspaceRepository.getWorkspace(workspaceId);

    // Find original assessment in workspace assessments, unlockedQuestions from results, or vault
    let source: Assessment | null = ws.assessments.find(
      (a) => a.id === parsed.assessmentId && a.mode !== "educator" && !a.isPreview &&
        (a.lifecycleStatus === "completed" || ws.results.some((r) => r.assessmentId === a.id && !r.isPreview))
    ) ?? null;

    if (!source) {
      const matchingResult = ws.results.find(
        (r) => !r.isPreview && (r.assessmentId === parsed.assessmentId || r.id === parsed.assessmentId)
      );
      if (matchingResult) {
        source = {
          id: matchingResult.assessmentId,
          title: matchingResult.assessmentTitle,
          subject: matchingResult.subject,
          academicLevel: matchingResult.academicLevel,
          mode: matchingResult.mode === "educator" ? "student" : matchingResult.mode,
          lifecycleStatus: "completed",
          attemptNumber: matchingResult.attemptNumber ?? 1,
          sourceTemplateId: matchingResult.assessmentId,
          completedResultId: matchingResult.id,
          lastEvaluationError: null,
          isPreview: false,
          classroomContext: matchingResult.classroomContext,
          sharedWithClassroom: Boolean(matchingResult.classroomContext),
          parentAssessmentId: matchingResult.parentAssessmentId ?? null,
          createdAt: matchingResult.submittedAt,
          durationMinutes: 20,
          totalMarks: matchingResult.totalMaxMarks,
          materialSummary: matchingResult.assessmentTitle,
          extractedConcepts: [],
          questions: matchingResult.unlockedQuestions,
          targetConcepts: matchingResult.conceptDeltas.map((c) => c.concept),
          educatorApproved: false,
        };
      }
    }

    if (!source && parsed.sealedGradingVault) {
      const vaulted = readOwnedGradingVault(parsed.sealedGradingVault, parsed.assessmentId, user.uid, false);
      if (vaulted?.lifecycleStatus === "completed") source = vaulted;
    }

    if (!source) {
      return NextResponse.json(
        { error: "Original assessment could not be found to create a retake." },
        { status: 404 }
      );
    }

    const templateKey = source.sourceTemplateId ?? source.id;
    const previousMaxAttempt = Math.max(
      source.attemptNumber ?? 1,
      ...ws.assessments
        .filter((a) => (a.sourceTemplateId ?? a.id) === templateKey)
        .map((a) => a.attemptNumber ?? 1)
    );

    const retakeAssessment: Assessment = {
      ...source,
      classroomId: source.classroomContext?.classroomId ?? null,
      sharedWithClassroom: Boolean(source.classroomContext),
      ownerUserId: user.uid,
      id: createId("assess"),
      sourceTemplateId: templateKey,
      attemptNumber: previousMaxAttempt + 1,
      lifecycleStatus: "ready",
      completedResultId: null,
      lastEvaluationError: null,
      isPreview: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await workspaceRepository.saveAssessment(workspaceId, retakeAssessment);

    const safeQuestions = retakeAssessment.questions.map((q) =>
      ClientSafeQuestionSchema.parse(q)
    );
    const sealedGradingVault = sealServerPayload(retakeAssessment);

    const clientPayload: ClientAssessmentPayload = {
      ...retakeAssessment,
      questions: safeQuestions,
      sealedGradingVault,
    };

    return NextResponse.json({ assessment: clientPayload }, { status: 200 });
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
    return NextResponse.json(
      {
        error:
          "Failed to initialize retake attempt.",
      },
      { status: 400 }
    );
  }
}
