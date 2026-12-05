import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { AuthError, requireAuthenticatedUser } from "@/lib/auth/service";
import { ClassroomIdSchema } from "@/lib/classrooms/consent";
import { leaveClassroomEnrollment } from "@/lib/classrooms/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import {
  CsrfValidationError,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";

export const runtime = "nodejs";

const LeaveSchema = z.object({
  classroomId: ClassroomIdSchema,
});

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const student = await requireAuthenticatedUser(["student"]);
    const body = await readValidatedJsonBody(request, 16 * 1024);
    const parsed = LeaveSchema.parse(body);

    await leaveClassroomEnrollment(student, parsed.classroomId);
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    if (err instanceof CsrfValidationError || err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof SyntaxError || err instanceof ZodError) {
      return NextResponse.json({ error: "Invalid classroom ID." }, { status: 400 });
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
      { error: "Failed to leave classroom." },
      { status: 500 }
    );
  }
}
