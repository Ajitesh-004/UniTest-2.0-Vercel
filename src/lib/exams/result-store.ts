import "server-only";
import { restrictedGradeSchema, type ExamResult, type ExamResultStatus } from "./completion-contracts";
import { completionSchemaReady, examClock, examIso, examReceipt, type ExamTime, type FinalizerRow } from "./finalizer";
import type { ExamTransaction } from "./publication-store";
import { ExamStudentError } from "./student-store";
import { integrityEventSchema } from "./integrity-contracts";
import { integritySchemaReady } from "./integrity-store";
import { recoverySchemaReady } from "./recovery-store";
import { currentRetakeConsent } from "./exam-consent-sql";
import { EXAM_GRADING_RECOVERY_SCHEMA, TEACHER_EXAM_SCHEMA } from "./teacher-contracts";
import type { ExamWorkScope } from "./grading-worker";

const waitMs = 15 * 60_000;
type ResultRow = FinalizerRow & {
  group_id: string; grading: ExamResultStatus["grading"];
  grading_payload: unknown; graded_at: ExamTime | null; released_at: ExamTime | null;
};

export async function listExamReceipts(tx: ExamTransaction, studentId: string) {
  if (!await completionSchemaReady(tx)) return [];
  const { rows } = await tx.query<FinalizerRow & {
    grading: ExamResultStatus["grading"]; released_at: ExamTime | null; released_score: { awarded: number; possible: number } | null;
  }>(
    `SELECT x.id, x.assignment_id, a.title, x.state, x.deadline_at, a.closes_at, x.submitted_at, x.submission_reason,
       j.state AS grading, r.released_at, CASE WHEN r.released_at IS NOT NULL THEN
         jsonb_build_object('awarded',r.grading_payload->'awardedMarks','possible',r.grading_payload->'totalMarks')
       END AS released_score FROM exam_attempts x JOIN classroom_assignments a ON a.id = x.assignment_id
       JOIN exam_grading_jobs j ON j.attempt_id = x.id LEFT JOIN exam_results r ON r.attempt_id = x.id
       WHERE x.student_id = $1 AND x.state = 'finalized' ORDER BY x.submitted_at DESC, x.id DESC LIMIT 50`, [studentId],
  );
  return rows.map(row => ({ receipt: examReceipt(row), grading: row.grading, released: row.released_at !== null,
    score: row.released_score }));
}

export async function readExamResult(tx: ExamTransaction, studentId: string, attemptId: string, includeGrade = false):
  Promise<{ status: ExamResultStatus; result?: ExamResult }> {
  if (!await completionSchemaReady(tx)) throw new ExamStudentError("Examination results are unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
  const { rows: [row] } = await tx.query<ResultRow>(
    `SELECT x.id, x.assignment_id, a.title, x.state, x.deadline_at, a.closes_at, x.submitted_at, x.submission_reason,
       s.group_id, j.state AS grading, r.grading_payload, r.graded_at, r.released_at
       FROM exam_attempts x JOIN classroom_assignments a ON a.id = x.assignment_id
       JOIN exam_paper_snapshots s ON s.id = x.snapshot_id JOIN exam_grading_jobs j ON j.attempt_id = x.id
       LEFT JOIN exam_results r ON r.attempt_id = x.id
       WHERE x.id = $1 AND x.student_id = $2 AND x.state = 'finalized'`, [attemptId, studentId],
  );
  if (!row) throw new ExamStudentError("Examination receipt not found.", 404, "EXAM_NOT_FOUND");
  const receipt = examReceipt(row);
  const status: ExamResultStatus = { receipt, serverNow: (await examClock(tx)).toISOString(),
    grading: row.grading, release: "pending", earliestAt: null };
  if (receipt.reason === "integrity" && await integritySchemaReady(tx)) {
    const { rows: [incident] } = await tx.query<{
      event_type: string; reason: string | null; elapsed_seconds: number; saved_answer_count: number;
    }>(
      `SELECT event_type, reason, elapsed_seconds, saved_answer_count FROM exam_integrity_incidents
        WHERE attempt_id = $1 AND classification = 'client_observation' AND action = 'finalized'`, [attemptId],
    );
    const event = integrityEventSchema.safeParse(incident?.event_type);
    if (incident?.reason && event.success) status.incident = {
      event: event.data, reason: incident.reason, elapsedSeconds: incident.elapsed_seconds, savedAnswerCount: incident.saved_answer_count,
    };
  }
  if (!row.graded_at || row.grading !== "graded") return { status };
  const parsed = restrictedGradeSchema.safeParse(row.grading_payload);
  if (!parsed.success) return { status: { ...status, grading: "needs_review" } };

  let releasedAt = row.released_at;
  if (!releasedAt) {
    await tx.query("SELECT id FROM exam_disclosure_groups WHERE id = $1 FOR UPDATE", [row.group_id]);
    const now = await examClock(tx);
    status.serverNow = now.toISOString();
    const { rows: [existing] } = await tx.query<{ released_at: ExamTime | null }>(
      "SELECT released_at FROM exam_results WHERE attempt_id = $1", [attemptId],
    );
    releasedAt = existing?.released_at ?? null;
    if (!releasedAt) {
      const recovery = await recoverySchemaReady(tx);
      const { rows: [oversight] } = await tx.query<{ ready: boolean }>(
        "SELECT EXISTS (SELECT FROM schema_migrations WHERE version = $1) AS ready", [TEACHER_EXAM_SCHEMA],
      );
      const { rows: [cohort] } = await tx.query<{ latest_close: ExamTime | null; outstanding: boolean }>(
        `WITH cohort AS (
           SELECT a.id, a.closes_at, a.state FROM classroom_assignments a
           JOIN exam_paper_snapshots s ON s.id = a.snapshot_id WHERE s.group_id = $1
         )
         SELECT (SELECT max(c.closes_at) FROM cohort c WHERE c.state <> 'cancelled'
           ${oversight?.ready ? `AND NOT EXISTS (SELECT FROM exam_assignment_actions h
             WHERE h.assignment_id = c.id AND h.action = 'cancel')` : ""}) AS latest_close,
           EXISTS (SELECT FROM exam_attempts x JOIN cohort c ON c.id = x.assignment_id WHERE x.state <> 'finalized')
           OR EXISTS (
             SELECT FROM exam_retake_grants r JOIN cohort c ON c.id = r.assignment_id
             JOIN exam_disclosure_groups g ON g.id = $1
             ${recovery ? `JOIN classroom_assignments a ON a.id = c.id
             JOIN exam_participations p ON p.id = r.participation_id
             JOIN exam_participation_consents pc ON pc.id = r.consent_id
             JOIN enrollments e ON e.classroom_id = p.classroom_id AND e.student_id = p.student_id` : ""}
             WHERE r.revoked_at IS NULL AND r.remaining_attempts > 0 AND least(r.expires_at, g.authorization_cap_at) > $2
             ${recovery ? `AND a.state = 'published' AND a.closes_at + interval '48 hours' > $2
             AND ${currentRetakeConsent}` : ""}
           ) AS outstanding`, [row.group_id, now],
      );
      if (!cohort || cohort.outstanding) return { status };
      const earliest = Math.max(Date.parse(receipt.submittedAt) + waitMs, +new Date(row.closes_at),
        cohort.latest_close ? +new Date(cohort.latest_close) : 0);
      if (+now < earliest) return { status: { ...status, earliestAt: new Date(earliest).toISOString(), release: "locked" } };
      await tx.query(
        `UPDATE exam_disclosure_groups SET sealed_at = COALESCE(sealed_at, $2),
          first_disclosed_at = COALESCE(first_disclosed_at, $2) WHERE id = $1`, [row.group_id, now],
      );
      await tx.query("UPDATE exam_results SET released_at = $2 WHERE attempt_id = $1", [attemptId, now]);
      releasedAt = now;
    }
  }
  status.release = "released";
  if (!includeGrade) return { status };
  const { awardedMarks, totalMarks, questions } = parsed.data;
  return { status, result: { receipt, releasedAt: examIso(releasedAt), awardedMarks, totalMarks, questions,
    revision: examRevision(parsed.data) } };
}

function examRevision(grade: ReturnType<typeof restrictedGradeSchema.parse>) {
  return grade.questions.filter(q => q.evaluation.correctness !== "correct").map(q => ({
    questionId: q.id, recommendation: q.evaluation.recommendedRevision,
  }));
}

export async function projectReleasedExams(tx: ExamTransaction, limit = 12, scope?: ExamWorkScope) {
  const { rows: [schema] } = await tx.query<{ ready: boolean }>(
    "SELECT EXISTS (SELECT FROM schema_migrations WHERE version = $1) AS ready", [EXAM_GRADING_RECOVERY_SCHEMA],
  );
  const { rows } = await tx.query<{
    attempt_id: string; student_id: string; assignment_id: string; attempt_number: number; grading_payload: unknown;
  }>(
    `SELECT r.attempt_id, x.student_id, x.assignment_id, x.attempt_number, r.grading_payload
       FROM exam_results r JOIN exam_attempts x ON x.id = r.attempt_id
       WHERE r.released_at IS NOT NULL AND r.learning_projected_at IS NULL
       ${schema?.ready ? "AND r.projection_failed_at IS NULL" : ""}
       AND ($2::uuid IS NULL OR x.assignment_id = $2) AND ($3::uuid IS NULL OR r.attempt_id = $3)
       ORDER BY r.released_at, r.attempt_id LIMIT $1 FOR UPDATE OF r SKIP LOCKED`,
    [limit, scope?.assignmentId ?? null, scope?.attemptId ?? null],
  );
  let processed = 0;
  // Batches lock different result rows, but may update the same projection keys.
  // Use a consistent key order before taking those additional locks.
  rows.sort((a, b) => a.student_id.localeCompare(b.student_id) ||
    a.assignment_id.localeCompare(b.assignment_id) || a.attempt_number - b.attempt_number);
  for (const row of rows) {
    const now = await examClock(tx);
    const grade = restrictedGradeSchema.safeParse(row.grading_payload);
    if (!grade.success) {
      if (schema?.ready) await tx.query("UPDATE exam_results SET projection_failed_at = $2 WHERE attempt_id = $1", [row.attempt_id, now]);
      continue;
    }
    await tx.query(
      `INSERT INTO exam_learning_projections (student_id, assignment_id, attempt_id, attempt_number, evidence, projected_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       ON CONFLICT (student_id, assignment_id) DO UPDATE SET attempt_id = EXCLUDED.attempt_id,
         attempt_number = EXCLUDED.attempt_number, evidence = EXCLUDED.evidence, projected_at = EXCLUDED.projected_at
       WHERE exam_learning_projections.attempt_number < EXCLUDED.attempt_number`,
      [row.student_id, row.assignment_id, row.attempt_id, row.attempt_number, JSON.stringify(examRevision(grade.data)), now],
    );
    await tx.query("UPDATE exam_results SET learning_projected_at = $2 WHERE attempt_id = $1", [row.attempt_id, now]);
    processed++;
  }
  return processed;
}
