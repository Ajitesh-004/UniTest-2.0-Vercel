import { z } from "zod";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { getDatabaseAdapter } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { hostedExamConfig } from "@/lib/exams/hosted-config";
import { hostedWrittenGradingEnabled, runHostedExamTick, verifyHostedExamWorkerTarget } from "@/lib/exams/hosted-coordinator";
import { examResponse, readExamBody, verifyExamOrigin } from "@/lib/exams/student-api";
import { examId } from "@/lib/exams/student-contracts";
import { ExamStudentError } from "@/lib/exams/student-store";
import { getHostedExamWorkerDatabase } from "@/lib/exams/worker-database";
import { CsrfValidationError, enforceDistributedRateLimit, PayloadTooLargeError } from "@/lib/security";

export const runtime = "nodejs";
export const maxDuration = 90;

const work = z.union([z.strictObject({ assignmentId: examId }), z.strictObject({ attemptId: examId })]);

export async function POST(request: Request) {
  const hosted = hostedExamConfig(request.url);
  if (!hosted) return examResponse({ error: "Not found." }, 404);
  try {
    verifyExamOrigin(request);
    const actor = await requireVerifiedUser(["student", "teacher"]);
    const scope = await readExamBody(request, work, 512);
    if (("assignmentId" in scope) !== (actor.role === "teacher")) return examResponse({ error: "Not found." }, 404);
    const rate = await enforceDistributedRateLimit(`exam_hosted_work:${actor.uid}`, 4);
    if (!rate.allowed) return examResponse({ error: "Try again later." }, 429, { "Retry-After": String(rate.retryAfterSeconds) });
    const application = getDatabaseAdapter();
    if (!(application instanceof PostgresDatabaseAdapter)) return examResponse({ error: "Examination storage is unavailable." }, 503);
    const owned = await application.withExamStudentTransaction(async tx => {
      const { rows: [row] } = "assignmentId" in scope
        ? await tx.query<{ allowed: boolean }>(
          "SELECT EXISTS (SELECT FROM classroom_assignments WHERE id = $1 AND teacher_id = $2) AS allowed",
          [scope.assignmentId, actor.uid],
        )
        : await tx.query<{ allowed: boolean }>(
          "SELECT EXISTS (SELECT FROM exam_attempts WHERE id = $1 AND student_id = $2 AND state = 'finalized') AS allowed",
          [scope.attemptId, actor.uid],
        );
      return row?.allowed === true;
    });
    if (!owned) return examResponse({ error: "Not found." }, 404);
    const db = getHostedExamWorkerDatabase(hosted.environment);
    if (!db || !await verifyHostedExamWorkerTarget(db, hosted.environment)) return examResponse({ error: "Examination storage is unavailable." }, 503);
    await runHostedExamTick(db, scope, hostedWrittenGradingEnabled());
    return examResponse({ ok: true });
  } catch (error) {
    if (error instanceof ExamStudentError) {
      return examResponse({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof AuthError || error instanceof CsrfValidationError || error instanceof PayloadTooLargeError) {
      return examResponse({ error: error.message, code: error.code }, error.statusCode);
    }
    if (error instanceof SyntaxError) return examResponse({ error: "Invalid JSON payload." }, 400);
    return examResponse({ error: "Examination processing is temporarily unavailable." }, 503);
  }
}
