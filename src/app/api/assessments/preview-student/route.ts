import { NextResponse } from "next/server";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { workspaceRepository } from "@/lib/storage/repository";
import {
  AssessmentSchema,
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
import { createId } from "@/lib/utils";

export const runtime = "nodejs";

/**
 * Converts an Educator Question Paper into a sandboxed "Preview as Student" session.
 * Strictly requires an authenticated, email-verified Teacher account (401/403 enforced).
 */
export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const user = await requireVerifiedUser(["teacher"]);

    const body = await readValidatedJsonBody<Record<string, unknown>>(
      request,
      512 * 1024
    );
    const paper = AssessmentSchema.parse(body?.assessment ?? body);
    const saved = await workspaceRepository.getAssessment(`user:${user.uid}`, paper.id);
    if (paper.mode !== "educator" || saved?.mode !== "educator") {
      return NextResponse.json({ error: "Question paper could not be found." }, { status: 404 });
    }

    const previewSession: Assessment = {
      ...paper,
      ownerUserId: user.uid,
      classroomId: null,
      classroomContext: undefined,
      sharedWithClassroom: false,
      id: createId("preview"),
      title: `[Student Preview] ${paper.title}`,
      mode: "student",
      lifecycleStatus: "ready",
      isPreview: true,
      attemptNumber: 1,
      completedResultId: null,
      createdAt: new Date().toISOString(),
    };

    const safeQuestions = previewSession.questions.map((q) =>
      ClientSafeQuestionSchema.parse(q)
    );
    const sealedGradingVault = sealServerPayload(previewSession);

    const payload: ClientAssessmentPayload = {
      ...previewSession,
      questions: safeQuestions,
      sealedGradingVault,
    };

    return NextResponse.json({ assessment: payload }, { status: 200 });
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
          "Could not start student preview for this question paper.",
      },
      { status: 400 }
    );
  }
}
