import "server-only";
import { randomUUID } from "node:crypto";
import { currentRetakeConsent } from "./exam-consent-sql";
import { recheckTeacherExamConsent } from "./teacher-privacy";
import { examClock } from "./finalizer";
import type { ExamTransaction } from "./publication-store";
import { EXAM_RETAKE_CAP_MS, EXAM_RETAKE_CUMULATIVE_LIMIT, type ExamRetake, type ExamRetakeRequest } from "./recovery-contracts";
import { recoverySchemaReady } from "./recovery-store";
export { currentRetakeConsent } from "./exam-consent-sql";
import { ExamStudentError } from "./student-store";

type EligibleGrant = { assignment_id: string; id: string; remaining_attempts: number; expires_at: Date | string; remarks: string | null };
function permission(row: EligibleGrant): ExamRetake {
  return { id: row.id, remaining: row.remaining_attempts, expiresAt: new Date(row.expires_at).toISOString(), remarks: row.remarks };
}

export async function studentRetakes(tx: ExamTransaction, studentId: string, ids: string[]) {
  if (!ids.length || !await recoverySchemaReady(tx)) return new Map<string, ExamRetake>();
  const { rows } = await tx.query<EligibleGrant>(`
    SELECT DISTINCT ON (a.id) a.id AS assignment_id, r.id, r.remaining_attempts,
      least(r.expires_at, g.authorization_cap_at, a.closes_at + interval '48 hours') AS expires_at, r.remarks
    FROM exam_retake_grants r JOIN classroom_assignments a ON a.id = r.assignment_id
    JOIN exam_paper_snapshots s ON s.id = a.snapshot_id JOIN exam_disclosure_groups g ON g.id = s.group_id
    JOIN exam_participations p ON p.id = r.participation_id JOIN exam_participation_consents pc ON pc.id = r.consent_id
    JOIN enrollments e ON e.classroom_id = p.classroom_id AND e.student_id = p.student_id
    WHERE p.student_id = $1 AND a.id = ANY($2::uuid[]) AND a.state = 'published' AND g.sealed_at IS NULL
      AND r.remaining_attempts > 0 AND r.revoked_at IS NULL AND r.valid_from <= clock_timestamp()
      AND least(r.expires_at, g.authorization_cap_at, a.closes_at + interval '48 hours') > clock_timestamp()
      AND ${currentRetakeConsent}
    ORDER BY a.id, r.expires_at, r.id`, [studentId, ids]);
  return new Map(rows.map(row => [row.assignment_id, permission(row)]));
}

function unavailable(): never {
  throw new ExamStudentError("Assignment or eligible participant not found.", 404, "EXAM_NOT_FOUND");
}

async function requireTeacherAssignment(tx: ExamTransaction, teacherId: string, assignmentId: string, write = false) {
  if (!await recoverySchemaReady(tx)) throw new ExamStudentError("Retake storage is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
  if (write) {
    // Lock the group first. A separate READ COMMITTED statement observes any lifecycle change
    // made by the previous lock holder, even when it only updated the assignment row.
    const { rows: [group] } = await tx.query(
      `SELECT g.id FROM classroom_assignments a
       JOIN exam_paper_snapshots s ON s.id = a.snapshot_id
       JOIN exam_disclosure_groups g ON g.id = s.group_id
       JOIN users u ON u.uid = a.teacher_id AND u.role = 'teacher' AND u.email_verified
       WHERE a.id = $1 AND a.teacher_id = $2 FOR UPDATE OF g`, [assignmentId, teacherId],
    );
    if (!group) unavailable();
  }
  const { rows: [assignment] } = await tx.query<{ state: string; closes_at: Date | string; sealed_at: Date | string | null; authorization_cap_at: Date | string }>(
    `SELECT a.state, a.closes_at, g.sealed_at, g.authorization_cap_at
     FROM classroom_assignments a JOIN exam_paper_snapshots s ON s.id = a.snapshot_id
     JOIN exam_disclosure_groups g ON g.id = s.group_id
     JOIN users u ON u.uid = a.teacher_id AND u.role = 'teacher' AND u.email_verified
     WHERE a.id = $1 AND a.teacher_id = $2 ${write ? "FOR SHARE OF a, u" : ""}`, [assignmentId, teacherId],
  );
  if (!assignment) unavailable();
  return assignment;
}

const eligibleParticipants = `
  FROM exam_participations p JOIN classroom_assignments a ON a.id = p.assignment_id
  JOIN exam_participation_consents pc ON pc.participation_id = p.id
  JOIN enrollments e ON e.classroom_id = p.classroom_id AND e.student_id = p.student_id
  JOIN classroom_assignment_targets target ON target.assignment_id = a.id AND target.classroom_id = p.classroom_id AND target.teacher_id = a.teacher_id
  JOIN classrooms room ON room.id = p.classroom_id AND room.teacher_id = a.teacher_id
  WHERE a.id = $1 AND ${currentRetakeConsent}
    AND EXISTS (SELECT FROM exam_attempts x WHERE x.participation_id = p.id AND x.consent_id = pc.id AND x.state = 'finalized')
`;

export async function listTeacherRetakes(tx: ExamTransaction, teacherId: string, assignmentId: string, participantId?: string, after?: string) {
  const assignment = await requireTeacherAssignment(tx, teacherId, assignmentId);
  const now = await examClock(tx);
  const cap = Math.min(+new Date(assignment.authorization_cap_at), +new Date(assignment.closes_at) + EXAM_RETAKE_CAP_MS);
  const { rows } = await tx.query<{
    id: string; consent_id: string; name: string; classroom: string; grants: ExamRetake[];
    score: { awarded: number; possible: number } | null;
  }>(`
    WITH scoped AS (SELECT p.id, pc.id AS consent_id, COALESCE(e.data->>'studentName', 'Student') AS name, COALESCE(room.data->>'name', 'Classroom') AS classroom,
    (SELECT jsonb_build_object('awarded', r.grading_payload->'awardedMarks', 'possible', r.grading_payload->'totalMarks')
       FROM exam_attempts x JOIN exam_results r ON r.attempt_id = x.id
       WHERE x.participation_id = p.id AND x.consent_id = pc.id
       ORDER BY x.attempt_number DESC LIMIT 1) AS score,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'remaining', t.remaining_attempts,
       'expiresAt', t.expires_at, 'remarks', t.remarks)) FROM exam_retake_grants t
       WHERE t.participation_id = p.id AND t.consent_id = pc.id AND t.revoked_at IS NULL
          AND t.remaining_attempts > 0 AND t.expires_at > $2), '[]'::jsonb) AS grants
    ${eligibleParticipants}
    AND ($3::uuid IS NULL OR p.id = $3))
    SELECT * FROM scoped s
    WHERE ($4::uuid IS NULL OR (s.name,s.id) > (SELECT name,id FROM scoped WHERE id = $4))
    ORDER BY name, id LIMIT 31`, [assignmentId, now, participantId ?? null, after ?? null]);
  await recheckTeacherExamConsent(tx, teacherId, rows);
  return { nextCursor: rows.length > 30 ? rows[29]!.id : null, participants: rows.slice(0, 30).map(({ id, name, classroom, grants, score }) => ({ id, name, classroom, grants, score })), serverNow: now.toISOString(), cap: new Date(cap).toISOString(),
    canGrant: assignment.state === "published" && !assignment.sealed_at && +now < cap };
}

export async function changeTeacherRetake(tx: ExamTransaction, teacherId: string, input: ExamRetakeRequest) {
  const assignment = await requireTeacherAssignment(tx, teacherId, input.assignmentId, true);
  if (input.action === "revoke") {
    const { rows: [scope] } = await tx.query<{ id: string; consent_id: string }>(
      "SELECT participation_id AS id, consent_id FROM exam_retake_grants WHERE id = $1 AND assignment_id = $2 AND issued_by = $3",
      [input.grantId, input.assignmentId, teacherId],
    );
    if (!scope) unavailable();
    await recheckTeacherExamConsent(tx, teacherId, [scope]);
    const now = await examClock(tx);
    const result = await tx.query<{ id: string }>(`
      UPDATE exam_retake_grants g SET revoked_at = COALESCE(g.revoked_at, $4)
      FROM exam_participations p, exam_participation_consents pc, classroom_assignments a, enrollments e
      WHERE g.id = $1 AND g.assignment_id = $2 AND g.issued_by = $3 AND g.remaining_attempts > 0
        AND a.id = g.assignment_id AND p.id = g.participation_id AND pc.id = g.consent_id
        AND e.classroom_id = p.classroom_id AND e.student_id = p.student_id AND ${currentRetakeConsent}
      RETURNING g.id`, [input.grantId, input.assignmentId, teacherId, now]);
    if (!result.rows.length) unavailable();
    return { revoked: true };
  }
  if (assignment.sealed_at || assignment.state !== "published") {
    throw new ExamStudentError("This paper is sealed or closed. Use a different secure paper.", 409, "EXAM_PAPER_SEALED");
  }
  const { rows: [participant] } = await tx.query<{ id: string; student_id: string; consent_id: string }>(`
    SELECT p.id, p.student_id, pc.id AS consent_id ${eligibleParticipants}
    AND p.id = $2 FOR SHARE OF e, pc`, [input.assignmentId, input.participationId]);
  if (!participant) unavailable();
  await recheckTeacherExamConsent(tx, teacherId, [participant]);
  const now = await examClock(tx);
  const { rows: [prior] } = await tx.query<EligibleGrant & { participation_id: string; consent_id: string }>(`
    SELECT * FROM exam_retake_grants WHERE issued_by = $1 AND assignment_id = $2 AND request_key = $3`,
  [teacherId, input.assignmentId, input.requestKey]);
  if (prior) {
    if (prior.participation_id !== participant.id || prior.consent_id !== participant.consent_id) unavailable();
    return { grant: permission(prior) };
  }
  const cap = Math.min(+new Date(assignment.authorization_cap_at), +new Date(assignment.closes_at) + EXAM_RETAKE_CAP_MS);
  const expires = input.expiresAt ? Date.parse(input.expiresAt) : Math.min(+now + 2 * 60 * 60 * 1000, cap);
  if (expires <= +now || expires > cap) throw new ExamStudentError("Choose a deadline before the authorization cap.", 400, "EXAM_RETAKE_DEADLINE");
  const { rows: [budget] } = await tx.query<{ used: number; reserved: number }>(`
    SELECT
      (SELECT count(*)::int FROM exam_attempts
       WHERE participation_id = $1 AND retake_grant_id IS NOT NULL) AS used,
      (SELECT COALESCE(sum(remaining_attempts), 0)::int FROM exam_retake_grants
       WHERE participation_id = $1 AND consent_id = $2
         AND revoked_at IS NULL AND remaining_attempts > 0 AND valid_from <= $3 AND expires_at > $3) AS reserved`,
    [participant.id, participant.consent_id, now]);
  if (!budget || budget.used + budget.reserved + input.extraAttempts > EXAM_RETAKE_CUMULATIVE_LIMIT) {
    throw new ExamStudentError("A student can use or reserve at most three additional attempts per assignment.", 409, "EXAM_RETAKE_LIMIT");
  }
  if (budget.reserved) {
    throw new ExamStudentError("Revoke the unused grant before issuing another.", 409, "EXAM_RETAKE_EXISTS");
  }
  const id = randomUUID();
  await tx.query(`
    INSERT INTO exam_retake_grants (id, participation_id, assignment_id, student_id, consent_id, issued_by,
      extra_attempts, remaining_attempts, reason, remarks, valid_from, expires_at, request_key)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11,$12)`,
  [id, participant.id, input.assignmentId, participant.student_id, participant.consent_id, teacherId,
    input.extraAttempts, input.reason, input.remarks ?? null, now, new Date(expires), input.requestKey]);
  return { grant: { id, remaining: input.extraAttempts, expiresAt: new Date(expires).toISOString(), remarks: input.remarks ?? null } };
}
