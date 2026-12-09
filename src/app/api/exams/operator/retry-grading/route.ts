import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { getDatabaseAdapter } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { operatorRetrySchema, retryOperatorGrading } from "@/lib/exams/operator-recovery";
import { localExamPublicationEnabled } from "@/lib/exams/publication-gate";
import { examResponse, readExamBody, verifyExamOrigin } from "@/lib/exams/student-api";
import { ExamStudentError } from "@/lib/exams/student-store";
import { CsrfValidationError, enforceDistributedRateLimit, PayloadTooLargeError } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const operators = process.env.UNITEST_LOCAL_EXAM_OPERATOR_IDS?.split(",").map(uid => uid.trim()).filter(Boolean);
  if (!localExamPublicationEnabled(request.url) || !operators?.length) return examResponse({ error: "Not found." }, 404);
  try {
    verifyExamOrigin(request);
    const operator = await requireVerifiedUser();
    if (!operators.includes(operator.uid)) return examResponse({ error: "Not found." }, 404);
    const rate = await enforceDistributedRateLimit(`exam_operator_retry:${operator.uid}`, 5);
    if (!rate.allowed) return examResponse({ error: "Please wait before trying again." }, 429, { "Retry-After": String(rate.retryAfterSeconds) });
    const input = await readExamBody(request, operatorRetrySchema, 4096);
    const db = getDatabaseAdapter();
    if (!(db instanceof PostgresDatabaseAdapter)) return examResponse({ error: "Examination storage is unavailable." }, 503);
    const queued = await db.withExamStudentTransaction(tx => retryOperatorGrading(tx, operator.uid, input));
    return examResponse(queued);
  } catch (error) {
    if (error instanceof ExamStudentError) return examResponse({ error: error.message, code: error.code }, error.status);
    if (error instanceof AuthError || error instanceof CsrfValidationError || error instanceof PayloadTooLargeError) {
      return examResponse({ error: error.message, code: error.code }, error.statusCode);
    }
    if (error instanceof SyntaxError) return examResponse({ error: "Invalid JSON payload." }, 400);
    return examResponse({ error: "Operator recovery could not be completed." }, 503);
  }
}
