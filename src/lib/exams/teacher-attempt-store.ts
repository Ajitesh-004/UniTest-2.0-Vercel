import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { restrictedGradeSchema } from "./completion-contracts";
import { examClock, examIso, type ExamTime } from "./finalizer";
import type { ExamTransaction } from "./publication-store";
import { ExamStudentError } from "./student-store";
import { EXAM_GRADING_RECOVERY_SCHEMA, gradingRetryMutation, MAX_TEACHER_GRADING_CYCLES, reviewMutation, TEACHER_PAGE_SIZE } from "./teacher-contracts";
import { ownedTeacherExam } from "./teacher-dashboard-store";
import { cohortQuery, recheckTeacherExamConsent, teacherExamMissing } from "./teacher-privacy";

type Attempt = {
  id: string; participation_id: string; consent_id: string; name: string; classroom: string; attempt_number: number;
  state: string; started_at: ExamTime; submitted_at: ExamTime | null; deadline_at: ExamTime; submission_reason: string | null;
  recovery_count: number; retake_grant_id: string | null;
};
type GradeRow = { grading_payload: unknown; graded_at: ExamTime; released_at: ExamTime | null };
type Incident = {
  id: string; event_type: string; classification: string; reason: string | null;
  recorded_at: ExamTime; elapsed_seconds: number; saved_answer_count: number; action: string;
};

async function authorizedAttempt(tx: ExamTransaction, teacherId: string, assignmentId: string, attemptId: string) {
  const { rows: [attempt] } = await tx.query<Attempt>(
    `WITH eligible AS (${cohortQuery})
       SELECT x.id, x.participation_id, x.consent_id, c.name, c.classroom, x.attempt_number, x.state, x.started_at,
         x.submitted_at, x.deadline_at, x.submission_reason, x.recovery_count, x.retake_grant_id
       FROM exam_attempts x JOIN eligible c ON c.id = x.participation_id AND c.consent_id = x.consent_id
       WHERE x.id = $4 AND x.assignment_id = ANY($2::uuid[])`, [teacherId, [assignmentId], null, attemptId],
  );
  if (!attempt) teacherExamMissing();
  return attempt;
}
function ticket(attempt: Attempt) { return { id: attempt.participation_id, consent_id: attempt.consent_id }; }

export async function teacherExamAttempt(tx: ExamTransaction, teacherId: string, assignmentId: string, attemptId: string, page: number) {
  const assignment = await ownedTeacherExam(tx, teacherId, assignmentId);
  const attempt = await authorizedAttempt(tx, teacherId, assignmentId, attemptId);
  const { rows: history } = await tx.query<{
    id: string; attempt_number: number; state: string; started_at: ExamTime; submitted_at: ExamTime | null;
    submission_reason: string | null; recovery_count: number; retake: boolean;
    grading: string | null; awarded: number | null; possible: number | null; integrity: boolean;
  }>(
    `SELECT x.id, x.attempt_number, x.state, x.started_at, x.submitted_at, x.submission_reason, x.recovery_count,
       x.retake_grant_id IS NOT NULL AS retake, j.state AS grading,
       (r.grading_payload->>'awardedMarks')::float8 AS awarded, (r.grading_payload->>'totalMarks')::float8 AS possible,
       EXISTS (SELECT FROM exam_integrity_incidents i WHERE i.attempt_id = x.id) AS integrity
       FROM exam_attempts x LEFT JOIN exam_results r ON r.attempt_id = x.id AND x.state = 'finalized'
       LEFT JOIN exam_grading_jobs j ON j.attempt_id = x.id
       WHERE x.participation_id = $1 AND x.consent_id = $2 ORDER BY x.attempt_number DESC LIMIT $3 OFFSET $4`,
    [attempt.participation_id, attempt.consent_id, TEACHER_PAGE_SIZE + 1, (page - 1) * TEACHER_PAGE_SIZE],
  );
  const { rows: [latestScore] } = await tx.query<{ awarded: number; possible: number }>(
    `SELECT (r.grading_payload->>'awardedMarks')::float8 AS awarded, (r.grading_payload->>'totalMarks')::float8 AS possible
       FROM exam_attempts x JOIN exam_results r ON r.attempt_id = x.id
       WHERE x.participation_id = $1 AND x.consent_id = $2 AND x.state = 'finalized' ORDER BY x.attempt_number DESC LIMIT 1`,
    [attempt.participation_id, attempt.consent_id],
  );
  const { rows: incidents } = await tx.query<Incident>(
    `SELECT id,event_type,classification,reason,recorded_at,elapsed_seconds,saved_answer_count,action
       FROM exam_integrity_incidents WHERE attempt_id = $1 AND $2 = 'finalized' ORDER BY recorded_at, id LIMIT 25`,
    [attemptId, attempt.state],
  );
  const { rows: interruptions } = await tx.query<{
    interrupted_at: ExamTime; recovery_cutoff: ExamTime; recovered_at: ExamTime | null;
  }>("SELECT interrupted_at,recovery_cutoff,recovered_at FROM exam_interruptions WHERE attempt_id = $1 ORDER BY lease_epoch LIMIT 10", [attemptId]);
  const { rows: reviews } = await tx.query<{
    incident_id: string; reviewer: string; outcome: string; remarks: string | null; recorded_at: ExamTime;
  }>(`SELECT v.incident_id, COALESCE(u.data->>'fullName','Teacher') AS reviewer,
       v.outcome, v.remarks, v.recorded_at FROM exam_incident_reviews v
       JOIN exam_integrity_incidents i ON i.id = v.incident_id JOIN users u ON u.uid = v.teacher_id
       WHERE i.attempt_id = $1 AND v.teacher_id = $2 ORDER BY v.recorded_at DESC, v.id DESC LIMIT $3 OFFSET $4`,
    [attemptId, teacherId, TEACHER_PAGE_SIZE + 1, (page - 1) * TEACHER_PAGE_SIZE]);
  const { rows: grants } = await tx.query<{
    id: string; extra_attempts: number; remaining_attempts: number; reason: string; remarks: string | null;
    valid_from: ExamTime; expires_at: ExamTime; revoked_at: ExamTime | null;
  }>(`SELECT id,extra_attempts,remaining_attempts,reason,remarks,valid_from,expires_at,revoked_at
        FROM exam_retake_grants WHERE participation_id = $1 AND consent_id = $2 AND issued_by = $3
        ORDER BY valid_from DESC, id DESC LIMIT $4 OFFSET $5`,
    [attempt.participation_id, attempt.consent_id, teacherId, TEACHER_PAGE_SIZE + 1, (page - 1) * TEACHER_PAGE_SIZE]);
  let grade: { awarded: number; possible: number; gradedAt: string; releasedAt: string | null; questions: {
    id: string; text: string; type: string; options: string[]; correctAnswer: string; studentResponse: string;
    correctness: import("@/lib/schemas").QuestionEvaluation["correctness"]; awarded: number; possible: number; feedback: string; attached: boolean;
  }[] } | null = null;
  if (attempt.state === "finalized") {
    const { rows: [stored] } = await tx.query<GradeRow>(
      "SELECT grading_payload, graded_at, released_at FROM exam_results WHERE attempt_id = $1", [attemptId],
    );
    if (stored) {
      const parsed = restrictedGradeSchema.safeParse(stored.grading_payload);
      if (parsed.success) {
        const { rows: attachments } = await tx.query<{ question_id: string }>(
          "SELECT question_id FROM exam_answer_attachments WHERE attempt_id = $1 ORDER BY question_id LIMIT 5", [attemptId],
        );
        const byQuestion = new Set(attachments.map(file => file.question_id));
        grade = { awarded: parsed.data.awardedMarks, possible: parsed.data.totalMarks,
          gradedAt: examIso(stored.graded_at), releasedAt: stored.released_at ? examIso(stored.released_at) : null,
          questions: parsed.data.questions.map(question => ({
            id: question.id, text: question.text, type: question.type, options: question.options,
            correctAnswer: question.correctAnswer, studentResponse: question.evaluation.studentResponse,
            correctness: question.evaluation.correctness, awarded: question.evaluation.marksAwarded,
            possible: question.evaluation.maxMarks, feedback: question.evaluation.constructiveFeedback,
            attached: byQuestion.has(question.id),
          })),
        };
      }
    }
  }
  const { rows: [job] } = await tx.query<{ state: string; cycles: number | null }>(
    `SELECT state, NULLIF(to_jsonb(j)->>'teacher_retry_cycles','')::int AS cycles
       FROM exam_grading_jobs j WHERE attempt_id = $1`, [attemptId],
  );
  await recheckTeacherExamConsent(tx, teacherId, [ticket(attempt)]);
  const now = await examClock(tx);
  const timeline = [
    { at: examIso(attempt.started_at), label: "Attempt started" },
    ...interruptions.flatMap(item => [
      { at: examIso(item.interrupted_at), label: "Technical interruption detected" },
      ...(item.recovered_at ? [{ at: examIso(item.recovered_at), label: "Writer lease recovered" }] : []),
    ]),
    ...incidents.map(item => ({ at: examIso(item.recorded_at), label: item.reason || item.event_type })),
    ...(attempt.submitted_at ? [{ at: examIso(attempt.submitted_at), label: "Submission confirmed" }] : []),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return {
    title: assignment.title, name: attempt.name, classroom: attempt.classroom, participationId: attempt.participation_id,
    state: attempt.state, number: attempt.attempt_number, startedAt: examIso(attempt.started_at), deadlineAt: examIso(attempt.deadline_at),
    submittedAt: attempt.submitted_at ? examIso(attempt.submitted_at) : null, reason: attempt.submission_reason,
    recoveryCount: attempt.recovery_count, retakeGrantId: attempt.retake_grant_id,
    gradingReview: job ? { state: job.state, remaining: job.cycles === null ? null : MAX_TEACHER_GRADING_CYCLES - job.cycles } : null,
    grade, timeline, latestScore: latestScore ?? null,
    interruptions: interruptions.map(item => ({
      interruptedAt: examIso(item.interrupted_at), recoverBy: examIso(item.recovery_cutoff),
      recoveredAt: item.recovered_at ? examIso(item.recovered_at) : null,
    })),
    incidents: incidents.map(i => ({ id: i.id, event: i.event_type, classification: i.classification, reason: i.reason,
      recordedAt: examIso(i.recorded_at), elapsedSeconds: i.elapsed_seconds, savedAnswers: i.saved_answer_count, action: i.action })),
    reviews: reviews.slice(0, TEACHER_PAGE_SIZE).map(r => ({ incidentId: r.incident_id, reviewer: r.reviewer, outcome: r.outcome,
      remarks: r.remarks, recordedAt: examIso(r.recorded_at) })),
    history: history.slice(0, TEACHER_PAGE_SIZE).map(x => ({ ...x, started_at: examIso(x.started_at),
      submitted_at: x.submitted_at ? examIso(x.submitted_at) : null })),
    grants: grants.slice(0, TEACHER_PAGE_SIZE).map(g => ({ id: g.id, reason: g.reason, remarks: g.remarks,
      createdAt: examIso(g.valid_from), expiresAt: examIso(g.expires_at), remaining: g.remaining_attempts,
      consumed: g.extra_attempts - g.remaining_attempts,
      state: g.revoked_at ? "revoked" : g.remaining_attempts === 0 ? "consumed" : new Date(g.expires_at) <= now ? "expired" : "unused" })),
    page, hasMore: [history, reviews, grants].some(items => items.length > TEACHER_PAGE_SIZE) && page < 100,
  };
}

export async function teacherExamAttachment(tx: ExamTransaction, teacherId: string, assignmentId: string, attemptId: string, questionId: string) {
  await ownedTeacherExam(tx, teacherId, assignmentId);
  const attempt = await authorizedAttempt(tx, teacherId, assignmentId, attemptId);
  if (attempt.state !== "finalized") teacherExamMissing();
  const { rows: [file] } = await tx.query<{ mime_type: string; base64: string }>(
    `SELECT f.mime_type, encode(f.content, 'base64') AS base64 FROM exam_answer_attachments f
       JOIN exam_results r ON r.attempt_id = f.attempt_id WHERE f.attempt_id = $1 AND f.question_id = $2`,
    [attemptId, questionId],
  );
  if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.mime_type)) teacherExamMissing();
  await recheckTeacherExamConsent(tx, teacherId, [ticket(attempt)]);
  return { mime: file.mime_type, bytes: Uint8Array.from(Buffer.from(file.base64, "base64")) };
}

export async function reviewTeacherIncident(tx: ExamTransaction, teacherId: string, assignmentId: string, attemptId: string,
  input: z.infer<typeof reviewMutation>) {
  await ownedTeacherExam(tx, teacherId, assignmentId);
  const attempt = await authorizedAttempt(tx, teacherId, assignmentId, attemptId);
  if (attempt.state !== "finalized") teacherExamMissing();
  const { rows: [incident] } = await tx.query<{ id: string }>(
    "SELECT id FROM exam_integrity_incidents WHERE id = $1 AND attempt_id = $2 AND classification = 'client_observation'",
    [input.incidentId, attemptId],
  );
  if (!incident) teacherExamMissing();
  await recheckTeacherExamConsent(tx, teacherId, [ticket(attempt)]);
  const now = await examClock(tx);
  await tx.query(
    `INSERT INTO exam_incident_reviews (id,incident_id,teacher_id,request_key,outcome,remarks,recorded_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (incident_id,request_key) DO NOTHING`,
    [randomUUID(), incident.id, teacherId, input.requestKey, input.outcome, input.remarks || null, now],
  );
  const { rows: [review] } = await tx.query<{ outcome: string; remarks: string | null; recorded_at: ExamTime }>(
    "SELECT outcome,remarks,recorded_at FROM exam_incident_reviews WHERE incident_id = $1 AND request_key = $2", [incident.id, input.requestKey],
  );
  if (!review || review.outcome !== input.outcome || review.remarks !== (input.remarks || null)) {
    throw new ExamStudentError("This request key was used for a different review.", 409, "EXAM_REVIEW_KEY_USED");
  }
  return { recordedAt: examIso(review.recorded_at), outcome: review.outcome };
}

export async function teacherIncidentExport(tx: ExamTransaction, teacherId: string, assignmentId: string, page: number, classroom?: string, after?: string) {
  await ownedTeacherExam(tx, teacherId, assignmentId);
  const { rows } = await tx.query<Incident & { participation_id: string; consent_id: string; name: string; classroom: string; attempt_number: number }>(
    `WITH eligible AS (${cohortQuery}), incidents AS (
       SELECT i.id, c.id AS participation_id, c.consent_id, c.name, c.classroom, x.attempt_number,
         i.event_type, i.recorded_at, i.elapsed_seconds, i.saved_answer_count, i.action
       FROM eligible c JOIN exam_attempts x ON x.participation_id = c.id AND x.consent_id = c.consent_id
       JOIN exam_integrity_incidents i ON i.attempt_id = x.id
       WHERE x.state = 'finalized' AND i.classification = 'client_observation')
       SELECT * FROM incidents i WHERE ($5::uuid IS NULL OR (i.recorded_at,i.id) > (SELECT recorded_at,id FROM incidents WHERE id = $5))
       ORDER BY i.recorded_at, i.id LIMIT 101 OFFSET $4`,
    [teacherId, [assignmentId], classroom ?? null, after ? 0 : (page - 1) * 100, after ?? null],
  );
  await recheckTeacherExamConsent(tx, teacherId, rows.map(row => ({ id: row.participation_id, consent_id: row.consent_id })));
  return { hasMore: rows.length > 100 && page < 100, nextCursor: rows.length > 100 ? rows[99]!.id : null, truncated: rows.length > 100 && page >= 100, rows: rows.slice(0, 100).map(row => ({
    name: row.name, classroom: row.classroom, number: row.attempt_number, event: row.event_type,
    recordedAt: examIso(row.recorded_at), elapsed: row.elapsed_seconds, saved: row.saved_answer_count, action: row.action,
  })) };
}

export async function retryTeacherGrading(tx: ExamTransaction, teacherId: string, assignmentId: string, attemptId: string,
  input: z.infer<typeof gradingRetryMutation>) {
  await ownedTeacherExam(tx, teacherId, assignmentId);
  const { rows: [schema] } = await tx.query<{ ready: boolean }>(
    "SELECT EXISTS (SELECT FROM schema_migrations WHERE version = $1) AS ready", [EXAM_GRADING_RECOVERY_SCHEMA],
  );
  if (!schema?.ready) throw new ExamStudentError("Grading recovery is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
  const attempt = await authorizedAttempt(tx, teacherId, assignmentId, attemptId);
  if (attempt.state !== "finalized") teacherExamMissing();
  const { rows: [job] } = await tx.query<{ state: string; teacher_retry_cycles: number; has_result: boolean }>(
    `SELECT state, teacher_retry_cycles, EXISTS (SELECT FROM exam_results WHERE attempt_id = $1) AS has_result
       FROM exam_grading_jobs WHERE attempt_id = $1 FOR UPDATE`, [attemptId],
  );
  if (!job) teacherExamMissing();
  await recheckTeacherExamConsent(tx, teacherId, [ticket(attempt)]);
  const { rows: [prior] } = await tx.query<{ teacher_id: string; reason: string; cycle: number; requested_at: ExamTime }>(
    "SELECT teacher_id, reason, cycle, requested_at FROM exam_grading_recoveries WHERE attempt_id = $1 AND request_key = $2",
    [attemptId, input.requestKey],
  );
  if (prior) {
    if (prior.teacher_id !== teacherId || prior.reason !== input.reason) {
      throw new ExamStudentError("This request key was used for a different retry.", 409, "EXAM_GRADING_RETRY_KEY_USED");
    }
    return { cycle: prior.cycle, requestedAt: examIso(prior.requested_at) };
  }
  if (job.state !== "needs_review" || job.has_result) {
    throw new ExamStudentError("Only a finalized attempt that needs grading review can be retried.", 409, "EXAM_GRADING_RETRY_STATE");
  }
  if (job.teacher_retry_cycles >= MAX_TEACHER_GRADING_CYCLES) {
    throw new ExamStudentError("Teacher retries are exhausted. Refer this attempt for operator review.", 409, "EXAM_GRADING_OPERATOR_REVIEW");
  }
  const cycle = job.teacher_retry_cycles + 1;
  const now = await examClock(tx);
  await tx.query(
    `INSERT INTO exam_grading_recoveries (attempt_id, request_key, teacher_id, cycle, reason, requested_at)
       VALUES ($1,$2,$3,$4,$5,$6)`, [attemptId, input.requestKey, teacherId, cycle, input.reason, now],
  );
  await tx.query(
    `UPDATE exam_grading_jobs SET state = 'queued', teacher_retry_cycles = $2, run_count = 0, next_run_at = $3,
       lease_token = NULL, lease_expires_at = NULL, failure_code = NULL WHERE attempt_id = $1`, [attemptId, cycle, now],
  );
  return { cycle, requestedAt: now.toISOString() };
}
