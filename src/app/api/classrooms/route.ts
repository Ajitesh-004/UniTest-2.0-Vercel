import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import {
  AuthError,
  requireAuthenticatedUser,
  requireVerifiedTeacher,
} from "@/lib/auth/service";
import { assertClassroomTeacher, createClassroomForTeacher } from "@/lib/classrooms/service";
import { DatabaseConfigError, getDatabaseAdapter } from "@/lib/db/adapter";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";

export const runtime = "nodejs";

export async function GET() {
  try {
    const user = await requireAuthenticatedUser();
    const db = getDatabaseAdapter();

    if (user.role === "teacher") {
      assertClassroomTeacher(user);
      const classrooms = await db.listTeacherClassrooms(user.uid);
      return NextResponse.json({ classrooms }, { status: 200 });
    }

    const enrollments = await db.listStudentEnrollments(user.uid);
    return NextResponse.json({ enrollments }, { status: 200 });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Failed to load classrooms." },
      { status: 500 }
    );
  }
}

const CreateClassroomSchema = z.object({
  name: z.string().min(2).max(140),
  subject: z.string().min(2).max(120),
  academicLevel: z.string().max(100).optional(),
  description: z.string().max(500).optional(),
});

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const teacher = await requireVerifiedTeacher();
    const rate = await enforceDistributedRateLimit(
      `classroom_create:${teacher.uid}`,
      10
    );
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Please wait ${rate.retryAfterSeconds}s before creating another classroom.` },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
      );
    }
    const body = await readValidatedJsonBody(request, 32 * 1024);
    const parsed = CreateClassroomSchema.parse(body);

    const classroom = await createClassroomForTeacher(teacher, parsed);
    return NextResponse.json({ classroom }, { status: 201 });
  } catch (err) {
    if (err instanceof CsrfValidationError || err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: err.issues[0]?.message || "Invalid classroom details." },
        { status: 400 }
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
      { error: "Failed to create classroom." },
      { status: 500 }
    );
  }
}
