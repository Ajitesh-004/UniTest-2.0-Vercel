import { verifyExamOrigin } from "@/lib/exams/student-api";
import { NextResponse } from "next/server";
import { AuthError, requireVerifiedTeacher } from "@/lib/auth/service";
import { DatabaseConfigError, getDatabaseAdapter } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { examPublicationSchema } from "@/lib/exams/publication";
import { examPublicationEnabled } from "@/lib/exams/publication-gate";
import { ExamPublicationError } from "@/lib/exams/publication-store";
import {
  CsrfValidationError, enforceDistributedRateLimit, PayloadTooLargeError,
  readValidatedJsonBody,
} from "@/lib/security";

export const runtime = "nodejs";

function respond(body: object, status: number, headers?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store", ...headers } });
}

function failure(error: unknown) {
  if (error instanceof CsrfValidationError || error instanceof PayloadTooLargeError || error instanceof AuthError) {
    return respond({ error: error.message, code: error.code }, error.statusCode);
  }
  if (error instanceof ExamPublicationError) return respond({ error: error.message }, error.status);
  if (error instanceof DatabaseConfigError) return respond({ error: "Classroom examination storage is unavailable." }, 503);
  if (error instanceof SyntaxError) return respond({ error: "Invalid JSON payload." }, 400);
  return respond({ error: "Classroom assignment request could not be completed." }, 500);
}

function postgres() {
  const db = getDatabaseAdapter();
  if (!(db instanceof PostgresDatabaseAdapter)) throw new ExamPublicationError("Examinations require PostgreSQL.", 503);
  return db;
}

export async function GET(request: Request) {
  if (!examPublicationEnabled(request.url)) return respond({ error: "Not found." }, 404);
  try {
    const teacher = await requireVerifiedTeacher();
    const db = postgres();
    const assignments = await db.listClassroomAssignments(teacher.uid);
    const classrooms = (await db.listTeacherClassrooms(teacher.uid)).map(({ id, name }) => ({ id, name }));
    return respond({ assignments, classrooms, serverNow: new Date().toISOString() }, 200);
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  if (!examPublicationEnabled(request.url)) return respond({ error: "Not found." }, 404);
  try {
    verifyExamOrigin(request);
    const teacher = await requireVerifiedTeacher();
    const db = postgres();
    const rate = await enforceDistributedRateLimit(`exam_publish:${teacher.uid}`, 5);
    if (!rate.allowed) return respond({ error: "Please wait before publishing again." }, 429,
      { "Retry-After": String(rate.retryAfterSeconds) });

    const parsed = examPublicationSchema.safeParse(await readValidatedJsonBody(request, 32 * 1024));
    if (!parsed.success) return respond({ error: parsed.error.issues[0]?.message ?? "Invalid assignment." }, 400);
    const { assignment, replayed } = await db.publishClassroomAssignment(teacher.uid, parsed.data);
    return respond({ assignment }, replayed ? 200 : 201);
  } catch (error) {
    return failure(error);
  }
}
