import { z } from "zod";
import { AuthError, requireVerifiedTeacher } from "@/lib/auth/service";
import { getDatabaseAdapter } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { examPublicationEnabled } from "@/lib/exams/publication-gate";
import { retakeGrantSchema, retakeRevokeSchema } from "@/lib/exams/recovery-contracts";
import { changeTeacherRetake, listTeacherRetakes } from "@/lib/exams/retake-store";
import { examResponse, readExamBody, verifyExamOrigin } from "@/lib/exams/student-api";
import { examId } from "@/lib/exams/student-contracts";
import { teacherInput, teacherParams } from "@/lib/exams/teacher-api";
import { ExamStudentError } from "@/lib/exams/student-store";
import { CsrfValidationError, enforceDistributedRateLimit, PayloadTooLargeError } from "@/lib/security";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
const mutation = z.discriminatedUnion("action", [retakeGrantSchema, retakeRevokeSchema]);

async function handle(request: Request, context: Context, write: boolean) {
  if (!examPublicationEnabled(request.url)) return examResponse({ error: "Not found." }, 404);
  try {
    if (write) verifyExamOrigin(request);
    const teacher = await requireVerifiedTeacher();
    const { id } = await context.params;
    if (!examId.safeParse(id).success) return examResponse({ error: "Not found." }, 404);
    const db = getDatabaseAdapter();
    if (!(db instanceof PostgresDatabaseAdapter)) return examResponse({ error: "Examinations require PostgreSQL." }, 503);
    const rate = await enforceDistributedRateLimit(`exam_teacher_retake_${write ? "write" : "read"}:${teacher.uid}`, write ? 10 : 60);
    if (!rate.allowed) return examResponse({ error: "Please wait before trying again." }, 429,
      { "Retry-After": String(rate.retryAfterSeconds) });
    if (!write) {
      const { participant, after } = teacherInput(z.strictObject({ participant: examId.optional(), after: examId.optional() }), teacherParams(request));
      return examResponse(await db.withExamStudentTransaction(tx => listTeacherRetakes(tx, teacher.uid, id, participant, after)));
    }
    const input = await readExamBody(request, mutation);
    if (input.assignmentId !== id) return examResponse({ error: "Not found." }, 404);
    return examResponse(await db.withExamStudentTransaction(tx => changeTeacherRetake(tx, teacher.uid, input)));
  } catch (error) {
    if (error instanceof ExamStudentError) return examResponse({ error: error.message, code: error.code }, error.status);
    if (error instanceof AuthError || error instanceof CsrfValidationError || error instanceof PayloadTooLargeError) {
      return examResponse({ error: error.message, code: error.code }, error.statusCode);
    }
    if (error instanceof SyntaxError) return examResponse({ error: "Invalid JSON payload." }, 400);
    return examResponse({ error: "Retake operation is unavailable." }, 503);
  }
}

export async function GET(request: Request, context: Context) { return handle(request, context, false); }
export async function POST(request: Request, context: Context) { return handle(request, context, true); }
