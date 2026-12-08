import "server-only";
import { z } from "zod";
import { examClock } from "./finalizer";
import type { ExamTransaction } from "./publication-store";
import { examId } from "./student-contracts";
import { ExamStudentError } from "./student-store";
import { MAX_TEACHER_GRADING_CYCLES } from "./teacher-contracts";

export const operatorRetrySchema = z.strictObject({
  attemptId: examId,
  requestKey: examId,
  reason: z.string().trim().min(1).max(500),
});

export async function retryOperatorGrading(tx: ExamTransaction, operatorId: string,
  input: z.infer<typeof operatorRetrySchema>) {
  const { rows: [schema] } = await tx.query<{ ready: boolean }>(
    "SELECT EXISTS (SELECT FROM schema_migrations WHERE version = '009_exam_operator_recovery') AS ready",
  );
  if (!schema?.ready) throw new ExamStudentError("Operator recovery is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
  const { rows: [job] } = await tx.query<{ state: string; teacher_retry_cycles: number; has_result: boolean }>(`
    SELECT j.state, j.teacher_retry_cycles, EXISTS (SELECT FROM exam_results WHERE attempt_id = j.attempt_id) AS has_result
    FROM exam_grading_jobs j JOIN exam_attempts x ON x.id = j.attempt_id
    WHERE j.attempt_id = $1 AND x.state = 'finalized' FOR UPDATE OF j`, [input.attemptId]);
  if (!job) throw new ExamStudentError("Grading job not found.", 404, "EXAM_NOT_FOUND");
  const { rows: [prior] } = await tx.query<{ operator_id: string; request_key: string; reason: string; requested_at: Date | string }>(
    "SELECT operator_id, request_key, reason, requested_at FROM exam_operator_recoveries WHERE attempt_id = $1", [input.attemptId],
  );
  if (prior) {
    if (prior.operator_id === operatorId && prior.request_key === input.requestKey && prior.reason === input.reason) {
      return { requestedAt: new Date(prior.requested_at).toISOString() };
    }
    throw new ExamStudentError("Operator allowance exhausted. Preserve the submitted evidence and investigate the grading fault.", 409, "EXAM_OPERATOR_EXHAUSTED");
  }
  if (job.state !== "needs_review" || job.has_result || job.teacher_retry_cycles < MAX_TEACHER_GRADING_CYCLES) {
    throw new ExamStudentError("Only a failed finalized job with exhausted teacher retries is eligible.", 409, "EXAM_OPERATOR_RETRY_STATE");
  }
  const now = await examClock(tx);
  await tx.query(`INSERT INTO exam_operator_recoveries (attempt_id, request_key, operator_id, reason, requested_at)
    VALUES ($1,$2,$3,$4,$5)`, [input.attemptId, input.requestKey, operatorId, input.reason, now]);
  await tx.query(`UPDATE exam_grading_jobs SET state = 'queued', run_count = 0, next_run_at = $2,
    lease_token = NULL, lease_expires_at = NULL, failure_code = NULL WHERE attempt_id = $1`, [input.attemptId, now]);
  return { requestedAt: now.toISOString() };
}
