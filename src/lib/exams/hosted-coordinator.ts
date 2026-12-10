import "server-only";
import { allowedGeminiKey } from "@/lib/gemini/access";
import { reconcileDueExams } from "./finalizer";
import { claimExamGrading, finishExamGrading, gradeExam, gradeObjectiveExam, loadExamGradingInput, type ExamWorkScope } from "./grading-worker";
import type { ExamTransaction } from "./publication-store";
import { projectReleasedExams } from "./result-store";
import { hostedExamWorkerRole, type HostedExamEnvironment } from "./hosted-config";

type WorkerDatabase = { withExamStudentTransaction<T>(run: (tx: ExamTransaction) => Promise<T>): Promise<T> };

export function verifyHostedExamWorkerTarget(db: WorkerDatabase, environment: HostedExamEnvironment) {
  return db.withExamStudentTransaction(async tx => {
    const { rows: [state] } = await tx.query<{ ready: boolean }>(
      `SELECT current_database() = 'unitest' AND current_user = $1
        AND EXISTS (SELECT FROM schema_migrations WHERE version = '009_exam_operator_recovery')
        AND NOT pg_has_role(current_user, 'unitest_owner', 'MEMBER')
        AND NOT pg_has_role(current_user, 'neon_superuser', 'MEMBER') AS ready`,
      [hostedExamWorkerRole(environment)],
    );
    return state?.ready === true;
  });
}

export function hostedWrittenGradingEnabled(env = process.env) {
  return env.VERCEL_ENV !== "production" && env.UNITEST_HOSTED_EXAM_AI_GRADING === "1" && Boolean(allowedGeminiKey(env));
}

export async function runHostedExamTick(db: WorkerDatabase, scope: ExamWorkScope, writtenGrading: boolean) {
  // The teacher wakes deadline maintenance across the isolated pilot. Grade and
  // projection selection stay within the authorized assignment or receipt.
  if (scope.assignmentId) await db.withExamStudentTransaction(tx => reconcileDueExams(tx));
  await db.withExamStudentTransaction(tx => projectReleasedExams(tx, 12, scope));

  const lease = await db.withExamStudentTransaction(tx => claimExamGrading(tx, scope, !writtenGrading));
  if (!lease) return;
  let grade = null;
  try {
    const input = await db.withExamStudentTransaction(tx => loadExamGradingInput(tx, lease));
    grade = writtenGrading
      ? await gradeExam(input, AbortSignal.timeout(35_000), Date.now() + 35_000)
      : await gradeObjectiveExam(input);
  } catch {
    // Preserve the finalized answers and let existing lease/backoff policy retry.
  }
  await db.withExamStudentTransaction(tx => finishExamGrading(tx, lease, grade));
}
