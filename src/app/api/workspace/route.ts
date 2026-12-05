import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireAuthenticatedUser } from "@/lib/auth/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import {
  AssessmentSchema,
  ClientSafeQuestionSchema,
  TutorChatMessageSchema,
  type ClientAssessmentPayload,
} from "@/lib/schemas";
import {
  CsrfValidationError,
  PayloadTooLargeError,
  readValidatedJsonBody,
  sealServerPayload,
  verifyCsrfOrigin,
} from "@/lib/security";
import { attachWorkspaceCookieHeader, getOrCreateWorkspaceId } from "@/lib/session";
import { workspaceRepository } from "@/lib/storage/repository";

export const runtime = "nodejs";

export async function GET() {
  try {
    const { workspaceId, isNew, user } = await getOrCreateWorkspaceId();
    const ws = await workspaceRepository.getWorkspace(workspaceId);

    const educatorAssessments = user?.role === "teacher"
      ? ws.assessments.filter((a) => a.mode === "educator")
      : [];

    // Only return non-completed, non-abandoned student assessments as active candidates
    const completedIds = new Set(ws.results.map((r) => r.assessmentId));
    const activeStudentAssessments: ClientAssessmentPayload[] = ws.assessments
      .filter(
        (a) =>
          a.mode !== "educator" &&
          !a.isPreview &&
          a.lifecycleStatus !== "completed" &&
          a.lifecycleStatus !== "abandoned" &&
          !completedIds.has(a.id)
      )
      .map((a) => ({
        ...a,
        questions: a.questions.map((q) => ClientSafeQuestionSchema.parse(q)),
        sealedGradingVault: sealServerPayload(user ? { ...a, ownerUserId: user.uid } : a),
      }));

    const headers = new Headers({ "Cache-Control": "no-store" });
    if (isNew) {
      attachWorkspaceCookieHeader(headers, workspaceId);
    }

    return NextResponse.json(
      {
        workspaceId,
        updatedAt: ws.updatedAt,
        educatorAssessments,
        activeStudentAssessments,
        results: ws.results,
        masteryProfile: ws.masteryProfile,
        tutorHistory: ws.tutorHistory ?? [],
      },
      { status: 200, headers }
    );
  } catch (err) {
    if (err instanceof DatabaseConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: "Failed to load workspace." },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const user = await requireAuthenticatedUser();
    const workspaceId = `user:${user.uid}`;
    const body = await readValidatedJsonBody<Record<string, unknown>>(
      request,
      512 * 1024
    );

    if (body?.educatorAssessment) {
      if (user.role !== "teacher") {
        return NextResponse.json(
          { error: "Access denied. Only Teacher accounts can save Question Papers." },
          { status: 403 }
        );
      }
      const parsed = AssessmentSchema.parse(body.educatorAssessment);
      const saved = await workspaceRepository.getAssessment(workspaceId, parsed.id);
      if (parsed.mode !== "educator" || saved?.mode !== "educator") {
        return NextResponse.json({ error: "Question paper could not be found." }, { status: 404 });
      }
      await workspaceRepository.saveAssessment(workspaceId, {
        ...parsed, ownerUserId: user.uid, isPreview: false, createdAt: saved.createdAt,
        classroomId: null, classroomContext: undefined, sharedWithClassroom: false,
      });
    }

    if (Array.isArray(body?.tutorHistory)) {
      const parsedChat = z.array(TutorChatMessageSchema).parse(body.tutorHistory);
      await workspaceRepository.saveTutorHistory(workspaceId, parsedChat);
    }

    return NextResponse.json({ ok: true }, { status: 200 });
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
      { error: "Failed to update workspace." },
      { status: 400 }
    );
  }
}

/**
 * Durably deletes personal workspace records (assessments, attempts, results, revision plans,
 * mastery profile, tutor history, and saved question papers) for the authenticated user,
 * while strictly preserving the user account, credentials, sessions, classrooms, and enrollments.
 */
export async function DELETE(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const user = await requireAuthenticatedUser();
    const body = await readValidatedJsonBody<{ confirm?: string }>(
      request,
      16 * 1024
    );
    const headerConfirm = request.headers.get("x-confirm-clear")?.trim();
    const confirmed =
      (body?.confirm ?? headerConfirm ?? "").trim().toUpperCase() === "CLEAR";

    if (!confirmed) {
      return NextResponse.json(
        {
          error:
            'Explicit confirmation required. Submit { "confirm": "CLEAR" } to clear workspace data.',
          code: "CONFIRMATION_REQUIRED",
        },
        { status: 400 }
      );
    }

    const summary = await workspaceRepository.clearWorkspace(`user:${user.uid}`);
    return NextResponse.json({ ok: true, summary }, { status: 200 });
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
      { error: "Failed to clear workspace data." },
      { status: 500 }
    );
  }
}
