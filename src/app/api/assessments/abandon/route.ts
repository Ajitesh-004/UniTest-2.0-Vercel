import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireAuthenticatedUser } from "@/lib/auth/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import {
  CsrfValidationError,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";
import { workspaceRepository } from "@/lib/storage/repository";

export const runtime = "nodejs";

const LifecyclePatchSchema = z.object({
  assessmentId: z.string().min(1),
  status: z.enum(["in_progress", "abandoned"]),
});

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const user = await requireAuthenticatedUser();
    const workspaceId = `user:${user.uid}`;
    const body = await readValidatedJsonBody(request, 16 * 1024);
    const parsed = LifecyclePatchSchema.parse(body);

    const existing = await workspaceRepository.getAssessment(
      workspaceId,
      parsed.assessmentId
    );
    if (existing && existing.lifecycleStatus === "completed") {
      return NextResponse.json(
        { error: "Completed assessments cannot be modified." },
        { status: 409 }
      );
    }

    await workspaceRepository.updateAssessmentLifecycle(
      workspaceId,
      parsed.assessmentId,
      parsed.status
    );

    return NextResponse.json({ ok: true, status: parsed.status }, { status: 200 });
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
      { error: "Invalid lifecycle update." },
      { status: 400 }
    );
  }
}
