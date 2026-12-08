import "server-only";
import type { ExamTransaction } from "./publication-store";
import type { ExamReceipt } from "./completion-contracts";
import { contactState, recordExamInterruption, recoverySchemaReady, type ContactRow } from "./recovery-store";

export const EXAM_COMPLETION_SCHEMA = "004_exam_finalization";
export type ExamTime = Date | string;
export const examIso = (value: ExamTime) => new Date(value).toISOString();
export async function examClock(tx: ExamTransaction) {
  const { rows: [row] } = await tx.query<{ now: ExamTime }>("SELECT clock_timestamp() AS now");
  if (!row) throw new Error("Examination clock unavailable");
  return new Date(row.now);
}

export async function completionSchemaReady(tx: ExamTransaction) {
  const { rows: [row] } = await tx.query<{ ready: boolean }>(
    "SELECT EXISTS (SELECT FROM schema_migrations WHERE version = $1) AS ready", [EXAM_COMPLETION_SCHEMA],
  );
  return row?.ready === true;
}

export type FinalizerRow = {
  id: string; assignment_id: string; title: string; state: string;
  deadline_at: ExamTime; closes_at: ExamTime; submitted_at: ExamTime | null;
  submission_reason: ExamReceipt["reason"] | null;
};

export function examReceipt(row: FinalizerRow): ExamReceipt {
  if (!row.submitted_at || !row.submission_reason) throw new Error("Missing examination receipt");
  return { attemptId: row.id, assignmentId: row.assignment_id, title: row.title,
    submittedAt: examIso(row.submitted_at), reason: row.submission_reason };
}

export async function finalizeLockedExam(
  tx: ExamTransaction, attempt: FinalizerRow, now: Date, reason: ExamReceipt["reason"],
  applyFinalAnswer?: () => Promise<unknown>,
) {
  if (attempt.state === "finalized") return examReceipt(attempt);
  const due = now >= new Date(attempt.deadline_at);
  const closure = +new Date(attempt.deadline_at) === +new Date(attempt.closes_at);
  if (!due && applyFinalAnswer) await applyFinalAnswer();
  const terminalReason = due && reason !== "interruption" ? (closure ? "assignment_closed" : "deadline") : reason;
  // Start the waiting period at reconciliation, even when the worker arrived late.
  await tx.query(
    "UPDATE exam_attempts SET state = 'finalized', submitted_at = $2, submission_reason = $3 WHERE id = $1",
    [attempt.id, now, terminalReason],
  );
  await tx.query("INSERT INTO exam_grading_jobs (attempt_id, state, next_run_at) VALUES ($1, 'queued', $2) ON CONFLICT DO NOTHING",
    [attempt.id, now]);
  return examReceipt({ ...attempt, submitted_at: now, submission_reason: terminalReason });
}

export async function reconcileDueExams(tx: ExamTransaction, studentId: string | null = null, limit = 12, recoveryReady?: boolean) {
  const recovery = recoveryReady ?? await recoverySchemaReady(tx);
  const { rows } = await tx.query<FinalizerRow & ContactRow>(
    `WITH cutoff AS MATERIALIZED (SELECT clock_timestamp() AS at)
     SELECT x.id, x.assignment_id, a.title, a.closes_at, x.state, x.deadline_at, x.submitted_at,
       x.submission_reason, x.last_seen_at, x.lease_epoch
       FROM exam_attempts x JOIN classroom_assignments a ON a.id = x.assignment_id
       CROSS JOIN cutoff
      WHERE x.state <> 'finalized' AND (x.deadline_at <= cutoff.at ${recovery ? `
        OR (x.state = 'in_progress' AND x.last_seen_at <= cutoff.at - interval '45 seconds')
        OR (x.state = 'interrupted' AND x.recovery_until <= cutoff.at)` : ""})
      AND ($1::text IS NULL OR x.student_id = $1)
      ORDER BY x.deadline_at, x.id LIMIT $2 FOR UPDATE OF x SKIP LOCKED`, [studentId, limit],
  );
  let finalized = 0;
  for (const row of rows) {
    const clock = await examClock(tx);
    const contact = recovery ? contactState(row, clock) : null;
    if (contact?.state === "interrupted") await recordExamInterruption(tx, row, clock);
    const interrupted = contact?.state === "interrupted" && +clock >= Date.parse(contact.recoveryUntil) &&
      Date.parse(contact.recoveryUntil) < Date.parse(contact.deadlineAt);
    if (interrupted || +clock >= +new Date(row.deadline_at)) {
      await finalizeLockedExam(tx, row, clock, interrupted ? "interruption" : "deadline");
      finalized++;
    }
  }
  return finalized;
}
