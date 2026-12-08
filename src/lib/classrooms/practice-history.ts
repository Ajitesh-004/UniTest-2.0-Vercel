import "server-only";
import { CLASSROOM_CONSENT_POLICY_VERSION, ClassroomIdSchema } from "@/lib/classrooms/consent";
import type { Classroom } from "@/lib/schemas";
import { AuthError } from "@/lib/auth/error";
import type { ExamTransaction } from "@/lib/exams/publication-store";
import { examIso, type ExamTime } from "@/lib/exams/finalizer";
import { z } from "zod";

export const practiceHistoryQuery = z.strictObject({
  classroom: ClassroomIdSchema, enrollment: z.string().uuid(), page: z.coerce.number().int().min(1).max(100).default(1),
});
export type PracticeHistoryQuery = z.infer<typeof practiceHistoryQuery>;

export async function sharedPracticeHistory(tx: ExamTransaction, teacher: string, query: PracticeHistoryQuery) {
  const scope = `FROM enrollments e JOIN classrooms room ON room.id = e.classroom_id
    JOIN users owner ON owner.uid = room.teacher_id AND owner.role = 'teacher' AND owner.email_verified
    WHERE room.id = $1 AND room.teacher_id = $2 AND e.data->>'id' = $3
      AND e.data->>'teacherId' = $2 AND e.data->>'classroomId' = $1 AND e.data->>'studentId' = e.student_id
      AND e.data#>>'{consent,granted}' = 'true' AND e.data#>>'{consent,policyVersion}' = '${CLASSROOM_CONSENT_POLICY_VERSION}'
      AND NULLIF(e.data#>>'{consent,id}', '') IS NOT NULL`;
  const args = [query.classroom, teacher, query.enrollment];
  const { rows: [member] } = await tx.query<{ student_id: string; consent: string }>(
    `SELECT e.student_id, e.data#>>'{consent,id}' AS consent ${scope}`, args,
  );
  if (!member) throw new AuthError("Shared practice history is unavailable.", 404, "CLASSROOM_SHARING_UNAVAILABLE");
  const size = 10;
  const { rows } = await tx.query<{ id: string; title: string; percentage: number; submitted_at: ExamTime }>(
    `SELECT id, COALESCE(data->>'assessmentTitle','Practice assessment') AS title, percentage, submitted_at
     FROM assessment_results WHERE owner_user_id = $4 AND shared_with_classroom AND NOT is_preview
       AND data->>'ownerUserId' = $4 AND data->>'mode' = 'student'
       AND data#>>'{classroomContext,classroomId}' = $1 AND data#>>'{classroomContext,teacherId}' = $2
       AND data#>>'{classroomContext,enrollmentId}' = $3 AND data#>>'{classroomContext,consentId}' = $5
     ORDER BY submitted_at DESC, id DESC LIMIT $6 OFFSET $7`,
    [...args, member.student_id, member.consent, size + 1, (query.page - 1) * size],
  );
  const current = await tx.query(
    `SELECT e.student_id ${scope} AND e.student_id = $4 AND e.data#>>'{consent,id}' = $5 FOR SHARE OF e, room, owner`,
    [...args, member.student_id, member.consent],
  );
  if (!current.rows.length) throw new AuthError("Sharing permissions changed. Refresh the classroom.", 409, "CLASSROOM_CONSENT_CHANGED");
  return { page: query.page, hasMore: rows.length > size && query.page < 100, results: rows.slice(0, size).map(row => ({
    id: row.id, title: row.title, percentage: Number(row.percentage), submittedAt: examIso(row.submitted_at),
  })) };
}

type PracticeSummaryRow = {
  student_id: string; enrollment_id: string; student_name: string; joined_at: ExamTime; consent_id: string | null;
  completed: number; score_sum: number; recent: {
    id: string; assessmentTitle: string; subject: string; percentage: number; totalMarksAwarded: number;
    totalMaxMarks: number; submittedAt: string;
  }[];
};

const rosterPredicate = `e.classroom_id = $1 AND e.data->>'teacherId' = $2
  AND e.data->>'classroomId' = $1 AND e.data->>'studentId' = e.student_id
  AND NULLIF(e.data->>'id','') IS NOT NULL`;
const revisionSql = `CASE WHEN e.data#>>'{consent,granted}' = 'true'
  AND e.data#>>'{consent,policyVersion}' = '${CLASSROOM_CONSENT_POLICY_VERSION}'
  THEN NULLIF(e.data#>>'{consent,id}','') END`;

export async function sharedPracticeSummary(tx: ExamTransaction, teacher: string, classroomId: string) {
  const args = [classroomId, teacher];
  const { rows: [room] } = await tx.query<{ data: Classroom; student_count: number }>(
    `SELECT c.data, c.student_count FROM classrooms c JOIN users u ON u.uid = c.teacher_id
      WHERE c.id = $1 AND c.teacher_id = $2 AND u.role = 'teacher' AND u.email_verified`, args,
  );
  if (!room) throw new AuthError("Classroom not found.", 404, "CLASSROOM_NOT_FOUND");
  const { rows } = await tx.query<PracticeSummaryRow>(
    `WITH roster AS (
       SELECT e.student_id, e.data->>'id' AS enrollment_id,
         e.data->>'studentName' AS student_name, e.joined_at, ${revisionSql} AS consent_id
       FROM enrollments e WHERE ${rosterPredicate}
     )
     SELECT m.*, history.completed, history.score_sum, history.recent FROM roster m
     CROSS JOIN LATERAL (
       SELECT count(*)::int AS completed, COALESCE(sum(r.percentage), 0)::float8 AS score_sum,
         COALESCE(jsonb_agg(jsonb_build_object(
           'id',r.id,'assessmentTitle',r.data->>'assessmentTitle','subject',r.data->>'subject',
           'percentage',r.percentage,'totalMarksAwarded',r.data->'totalMarksAwarded',
           'totalMaxMarks',r.data->'totalMaxMarks','submittedAt',r.submitted_at
         ) ORDER BY r.submitted_at DESC, r.id DESC) FILTER (WHERE r.recent_rank <= 8), '[]'::jsonb) AS recent
       FROM (
         SELECT r.id, r.percentage, r.data, r.submitted_at,
           row_number() OVER (ORDER BY submitted_at DESC, id DESC) AS recent_rank
         FROM assessment_results r
         WHERE m.consent_id IS NOT NULL AND r.owner_user_id = m.student_id AND r.shared_with_classroom AND NOT r.is_preview
           AND r.data->>'ownerUserId' = m.student_id AND r.data->>'mode' = 'student'
           AND r.data#>>'{classroomContext,classroomId}' = $1 AND r.data#>>'{classroomContext,teacherId}' = $2
           AND r.data#>>'{classroomContext,enrollmentId}' = m.enrollment_id AND r.data#>>'{classroomContext,consentId}' = m.consent_id
       ) r
     ) history ORDER BY m.joined_at DESC, m.student_id`, args,
  );
  const tickets = rows.filter(row => row.consent_id).map(({ student_id, enrollment_id, consent_id }) => ({
    student_id, enrollment_id, consent_id,
  }));
  const { rows: current } = await tx.query(
    `SELECT e.student_id FROM enrollments e
     JOIN classrooms c ON c.id = e.classroom_id AND c.teacher_id = $2
     JOIN users u ON u.uid = c.teacher_id AND u.role = 'teacher' AND u.email_verified
     JOIN jsonb_to_recordset($3::jsonb) AS t(student_id text, enrollment_id text, consent_id text)
       ON t.student_id = e.student_id AND t.enrollment_id = e.data->>'id' AND t.consent_id = ${revisionSql}
     WHERE ${rosterPredicate}
     ORDER BY e.student_id FOR SHARE OF e, c, u`, [...args, JSON.stringify(tickets)],
  );
  if (current.length !== tickets.length) {
    throw new AuthError("Sharing permissions changed. Refresh the classroom.", 409, "CLASSROOM_CONSENT_CHANGED");
  }
  const totalSharedCompletions = rows.reduce((sum, row) => sum + row.completed, 0);
  const totalMarks = rows.reduce((sum, row) => sum + row.score_sum, 0);
  return {
    classroom: { ...room.data, studentCount: room.student_count },
    summary: { enrolledCount: rows.length, sharingStudentsCount: tickets.length, totalSharedCompletions,
      classAverageScore: totalSharedCompletions ? Math.round(totalMarks / totalSharedCompletions) : null },
    students: rows.map(row => ({ studentId: row.enrollment_id, studentName: row.student_name,
      joinedAt: examIso(row.joined_at), sharingEnabled: row.consent_id !== null, completedCount: row.completed,
      averageScore: row.completed ? Math.round(row.score_sum / row.completed) : null, recentResults: row.recent })),
  };
}
