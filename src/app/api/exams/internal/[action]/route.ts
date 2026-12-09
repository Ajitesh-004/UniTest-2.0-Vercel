import { createHash, timingSafeEqual } from "node:crypto";
import { completionSchemaReady, reconcileDueExams } from "@/lib/exams/finalizer";
import { claimExamGrading, finishExamGrading, gradeExam, loadExamGradingInput } from "@/lib/exams/grading-worker";
import { localExamPublicationEnabled } from "@/lib/exams/publication-gate";
import { projectReleasedExams } from "@/lib/exams/result-store";
import { examResponse } from "@/lib/exams/student-api";
import { getLocalExamWorkerDatabase } from "@/lib/exams/worker-database";
import { enforceDistributedRateLimit } from "@/lib/security";

export const runtime = "nodejs";
export const maxDuration = 75;

const digest = (value: string) => createHash("sha256").update(value).digest();
export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
  if (!localExamPublicationEnabled(request.url)) return examResponse({ error: "Not found." }, 404);
  const secret = process.env.UNITEST_LOCAL_EXAM_WORKER_SECRET?.trim();
  if (!secret || secret.length < 32 ||
      !timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return examResponse({ error: "Worker authorization required." }, 401);
  }
  const { action } = await context.params;
  if (!["reconcile", "grade", "project"].includes(action)) return examResponse({ error: "Not found." }, 404);
  try {
    const db = getLocalExamWorkerDatabase();
    if (!db) {
      return examResponse({ error: "Examination storage is unavailable." }, 503);
    }
    const rate = await enforceDistributedRateLimit(`exam_worker:${action}`, 120);
    if (!rate.allowed) return examResponse({ error: "Worker invocation limit reached." }, 429, { "Retry-After": String(rate.retryAfterSeconds) });
    if (!await db.withExamStudentTransaction(completionSchemaReady)) return examResponse({ error: "Examination storage is unavailable." }, 503);
    if (action === "reconcile") return examResponse({ processed: await db.withExamStudentTransaction(tx => reconcileDueExams(tx)) });
    if (action === "project") return examResponse({ processed: await db.withExamStudentTransaction(tx => projectReleasedExams(tx)) });
    const lease = await db.withExamStudentTransaction(claimExamGrading);
    if (!lease) return examResponse({ processed: 0 });
    let grade = null;
    try {
      const input = await db.withExamStudentTransaction(tx => loadExamGradingInput(tx, lease));
      grade = await gradeExam(input, AbortSignal.timeout(55_000), Date.now() + 55_000);
    } catch {
      // Failure details and provider data never leave the worker.
    }
    const outcome = await db.withExamStudentTransaction(tx => finishExamGrading(tx, lease, grade));
    return examResponse({ processed: outcome === "lease_lost" ? 0 : 1, outcome });
  } catch {
    return examResponse({ error: "Worker could not complete this batch." }, 503);
  }
}
