import "server-only";
import { currentRetakeConsent } from "./exam-consent-sql";
import type { ExamTransaction } from "./publication-store";
import { ExamStudentError } from "./student-store";
import { TEACHER_EXAM_SCHEMA } from "./teacher-contracts";

export function teacherExamMissing(): never {
  throw new ExamStudentError("Assignment or authorized examination record not found.", 404, "EXAM_NOT_FOUND");
}

export async function requireTeacherExamSchema(tx: ExamTransaction) {
  const { rows: [row] } = await tx.query<{ ready: boolean }>(
    "SELECT EXISTS (SELECT FROM schema_migrations WHERE version = $1) AS ready", [TEACHER_EXAM_SCHEMA],
  );
  if (!row?.ready) throw new ExamStudentError("Teacher examination storage is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
}

export const examCohortJoins = `
  FROM exam_participations p JOIN classroom_assignments a ON a.id = p.assignment_id
  JOIN users owner ON owner.uid = a.teacher_id AND owner.role = 'teacher' AND owner.email_verified
  JOIN classroom_assignment_targets target ON target.assignment_id = a.id AND target.classroom_id = p.classroom_id
    AND target.teacher_id = a.teacher_id
  JOIN classrooms room ON room.id = target.classroom_id AND room.teacher_id = a.teacher_id
  JOIN exam_participation_consents pc ON pc.participation_id = p.id
  JOIN enrollments e ON e.classroom_id = p.classroom_id AND e.student_id = p.student_id
`;
export type ConsentTicket = { id: string; consent_id: string };
export const cohortQuery = `
  SELECT p.id, p.assignment_id, p.classroom_id, pc.id AS consent_id,
    COALESCE(NULLIF(e.data->>'studentName',''), 'Student') AS name,
    COALESCE(NULLIF(room.data->>'name',''), 'Classroom') AS classroom
  ${examCohortJoins}
  WHERE a.teacher_id = $1 AND a.id = ANY($2::uuid[])
    AND ($3::text IS NULL OR p.classroom_id = $3) AND ${currentRetakeConsent}
`;

// Lock the same enrollment and consent revisions after all protected reads.
// The caller returns no response data if a ticket changed, including during export.
export async function recheckTeacherExamConsent(tx: ExamTransaction, teacherId: string, tickets: ConsentTicket[]) {
  if (!tickets.length) return;
  const unique = [...new Map(tickets.map(row => [row.id, { id: row.id, consent_id: row.consent_id }])).values()];
  const { rows } = await tx.query<ConsentTicket>(
    `SELECT p.id, pc.id AS consent_id ${examCohortJoins}
     JOIN jsonb_to_recordset($2::jsonb) AS requested(id uuid, consent_id uuid)
       ON requested.id = p.id AND requested.consent_id = pc.id
     WHERE a.teacher_id = $1 AND ${currentRetakeConsent}
     ORDER BY p.id FOR SHARE OF e, pc, room, owner`, [teacherId, JSON.stringify(unique)],
  );
  if (rows.length !== unique.length) {
    throw new ExamStudentError("Sharing permissions changed. Refresh to see the current records.", 409, "EXAM_CONSENT_CHANGED");
  }
}
