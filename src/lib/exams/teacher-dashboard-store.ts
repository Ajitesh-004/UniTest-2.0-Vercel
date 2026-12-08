import "server-only";
import type { ExamTransaction } from "./publication-store";
import { examIso, type ExamTime } from "./finalizer";
import { cohortQuery, recheckTeacherExamConsent, requireTeacherExamSchema, teacherExamMissing } from "./teacher-privacy";
import {
  ANALYTICS_MINIMUM, TEACHER_PAGE_SIZE, type AssignmentQuery, type ExamStatistics, type ParticipationStatus,
  type SubmissionQuery, type TeacherAssignment, type TeacherSubmission,
} from "./teacher-contracts";

const ANALYTICS_MAX = 500;
const METRICS_ATTEMPT_MAX = 3000;
const statusSql = `CASE
  WHEN a.state <> 'published' THEN a.state
  WHEN a.closes_at <= clock_timestamp() THEN 'closed'
  WHEN a.available_at > clock_timestamp() THEN 'upcoming' ELSE 'available' END`;

type AssignmentRow = Omit<TeacherAssignment, "publishedAt" | "availableAt" | "closesAt" | "maximumMarks"> & {
  publishedAt: ExamTime; availableAt: ExamTime; closesAt: ExamTime; maximumMarks: string; group_id: string;
};
const assignmentSql = `
  SELECT a.id, a.title, a.state, a.published_at AS "publishedAt", a.available_at AS "availableAt",
    a.closes_at AS "closesAt", a.duration_seconds / 60 AS "durationMinutes",
    COALESCE(s.content->>'title', a.title) AS "sourcePaper", s.max_marks AS "maximumMarks",
    s.group_id, ${statusSql} AS status,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', COALESCE(c.data->>'name', 'Classroom')) ORDER BY c.id)
      FROM classroom_assignment_targets t JOIN classrooms c ON c.id = t.classroom_id AND c.teacher_id = a.teacher_id
      WHERE t.assignment_id = a.id AND t.teacher_id = a.teacher_id), '[]'::jsonb) AS classrooms
  FROM classroom_assignments a JOIN exam_paper_snapshots s ON s.id = a.snapshot_id
  JOIN users owner ON owner.uid = a.teacher_id AND owner.role = 'teacher' AND owner.email_verified
`;
function assignmentView(row: AssignmentRow): TeacherAssignment {
  return {
    id: row.id, title: row.title, state: row.state, status: row.status, sourcePaper: row.sourcePaper,
    durationMinutes: row.durationMinutes, maximumMarks: Number(row.maximumMarks), classrooms: row.classrooms,
    publishedAt: examIso(row.publishedAt), availableAt: examIso(row.availableAt), closesAt: examIso(row.closesAt),
  };
}

export async function ownedTeacherExam(tx: ExamTransaction, teacherId: string, assignmentId: string, ready = true) {
  if (ready) await requireTeacherExamSchema(tx);
  const { rows: [row] } = await tx.query<AssignmentRow>(
    `${assignmentSql} WHERE a.id = $1 AND a.teacher_id = $2`, [assignmentId, teacherId],
  );
  if (!row) teacherExamMissing();
  return row;
}

type SubmissionRow = {
  id: string; consent_id: string; assignment_id: string; name: string; classroom: string; classroom_id: string;
  status: ParticipationStatus; attempt_id: string | null; attempt_number: number | null; started_at: ExamTime | null;
  submitted_at: ExamTime | null; submission_reason: string | null; saved_count: number | null;
  grading: string | null; student_release: string | null; score: TeacherSubmission["score"];
  integrity: boolean; retakes: number; ever_submitted: boolean; latest_finalized: boolean; active: boolean;
};
const submissionSql = `
  SELECT c.*, x.id AS attempt_id, x.attempt_number, x.started_at, x.submitted_at, x.submission_reason,
    CASE
      WHEN x.id IS NULL THEN 'not_started'
      WHEN x.state = 'interrupted' THEN 'interruption'
      WHEN x.state <> 'finalized' THEN 'in_progress'
      WHEN x.submission_reason IN ('deadline','assignment_closed') THEN 'expired'
      WHEN x.submission_reason IN ('normal','integrity','interruption') THEN x.submission_reason
      ELSE 'other' END AS status,
    j.state AS grading,
    CASE WHEN result.released_at IS NOT NULL THEN 'released'
         WHEN result.attempt_id IS NOT NULL THEN 'locked'
         WHEN x.state = 'finalized' THEN 'pending' END AS student_release,
    CASE WHEN x.state = 'finalized' THEN (SELECT count(*)::int FROM exam_answers b
      WHERE b.attempt_id = x.id AND (b.value->>'kind' = 'option' OR (b.value->>'kind' = 'text'
       AND b.value->>'text' ~ '[^[:space:]]') OR EXISTS (
        SELECT FROM exam_answer_attachments f WHERE f.attempt_id = b.attempt_id AND f.question_id = b.question_id))) END AS saved_count,
    EXISTS (SELECT FROM exam_integrity_incidents i WHERE i.attempt_id = x.id) AS integrity,
    scored.score,
    EXISTS (SELECT FROM exam_attempts y WHERE y.participation_id = c.id AND y.consent_id = c.consent_id AND y.state = 'finalized') AS ever_submitted,
    COALESCE(x.state = 'finalized', false) AS latest_finalized,
    COALESCE(x.state IN ('interrupted', 'in_progress'), false) AS active,
    (SELECT COALESCE(sum(t.remaining_attempts), 0)::int FROM exam_retake_grants t
       WHERE t.participation_id = c.id AND t.consent_id = c.consent_id AND t.revoked_at IS NULL
         AND a.state = 'published' AND g.sealed_at IS NULL AND t.valid_from <= clock_timestamp()
         AND least(t.expires_at, g.authorization_cap_at, a.closes_at + interval '48 hours') > clock_timestamp()) AS retakes
  FROM eligible c JOIN classroom_assignments a ON a.id = c.assignment_id
  JOIN exam_paper_snapshots s ON s.id = a.snapshot_id JOIN exam_disclosure_groups g ON g.id = s.group_id
  LEFT JOIN LATERAL (
    SELECT x.* FROM exam_attempts x WHERE x.participation_id = c.id AND x.consent_id = c.consent_id
    ORDER BY x.attempt_number DESC LIMIT 1
  ) x ON true
  LEFT JOIN exam_grading_jobs j ON j.attempt_id = x.id
  LEFT JOIN exam_results result ON result.attempt_id = x.id
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('awarded', r.grading_payload->'awardedMarks', 'possible', r.grading_payload->'totalMarks') AS score
    FROM exam_attempts y JOIN exam_results r ON r.attempt_id = y.id
    WHERE y.participation_id = c.id AND y.consent_id = c.consent_id AND y.state = 'finalized'
    ORDER BY y.attempt_number DESC LIMIT 1
  ) scored ON true
`;

function submissionView(row: SubmissionRow): TeacherSubmission {
  return {
    id: row.id, name: row.name, classroom: row.classroom, classroomId: row.classroom_id, status: row.status,
    attemptId: row.attempt_id, attemptNumber: row.attempt_number,
    startedAt: row.started_at ? examIso(row.started_at) : null, submittedAt: row.submitted_at ? examIso(row.submitted_at) : null,
    reason: row.submission_reason, savedCount: row.saved_count, grading: row.grading, release: row.student_release,
    score: row.score, integrity: row.integrity, retakes: row.retakes,
  };
}

export async function teacherSubmissions(tx: ExamTransaction, teacherId: string, assignmentId: string,
  query: SubmissionQuery, size = TEACHER_PAGE_SIZE, scoredOnly = false) {
  await ownedTeacherExam(tx, teacherId, assignmentId);
  const sorts = {
    name: "name, id", recent: "COALESCE(submitted_at, started_at) DESC NULLS LAST, id",
    score: "(score->>'awarded')::numeric / NULLIF((score->>'possible')::numeric, 0) DESC NULLS LAST, id",
  };
  const { rows } = await tx.query<SubmissionRow>(
    `WITH eligible AS (${cohortQuery}), submissions AS (${submissionSql}),
     ranked AS (
       SELECT *, row_number() OVER (ORDER BY ${sorts[query.sort]}) AS position
       FROM submissions
       WHERE ($4::text IS NULL OR strpos(lower(name), lower($4)) > 0)
         AND ($5::text IS NULL OR status = $5) AND (NOT $8::boolean OR score IS NOT NULL)
     )
     SELECT * FROM ranked
     WHERE ($9::uuid IS NULL OR position > (SELECT position FROM ranked WHERE id = $9))
     ORDER BY position LIMIT $6 OFFSET $7`,
    [teacherId, [assignmentId], query.classroom ?? null, query.q || null, query.status ?? null,
      size + 1, query.after ? 0 : (query.page - 1) * size, scoredOnly, query.after ?? null],
  );
  const page = rows.slice(0, size);
  await recheckTeacherExamConsent(tx, teacherId, rows);
  return { submissions: page.map(submissionView), hasMore: rows.length > size, page: query.page,
    nextCursor: rows.length > size ? page.at(-1)?.id ?? null : null };
}

async function scanAssignments(tx: ExamTransaction, teacherId: string, ids: string[]) {
  if (!ids.length) return [];
  const { rows } = await tx.query<SubmissionRow>(
    `WITH eligible AS (
       SELECT * FROM (SELECT cohort.*, row_number() OVER
         (PARTITION BY assignment_id ORDER BY id) AS slot FROM (${cohortQuery}) cohort) counted
       WHERE slot <= $4
     ) ${submissionSql}`, [teacherId, ids, null, ANALYTICS_MAX + 1],
  );
  return rows;
}

function counts(rows: TeacherSubmission[]) {
  const counts: Record<ParticipationStatus, number> = {
    not_started: 0, in_progress: 0, normal: 0, integrity: 0, interruption: 0, expired: 0, other: 0,
  };
  for (const row of rows) counts[row.status]++;
  return counts;
}

function progress(rows: TeacherSubmission[]) {
  return {
    pending: rows.filter(row => row.grading === "queued" || row.grading === "running" || row.grading === "retry").length,
    review: rows.filter(row => row.grading === "needs_review").length,
    outstandingGrants: rows.reduce((sum, row) => sum + row.retakes, 0),
    released: rows.filter(row => row.release === "released").length,
    awaitingRelease: rows.filter(row => row.release === "locked" || row.release === "pending").length,
  };
}

export async function teacherAssignments(tx: ExamTransaction, teacherId: string, query: AssignmentQuery) {
  await requireTeacherExamSchema(tx);
  const { rows } = await tx.query<AssignmentRow>(`${assignmentSql}
    WHERE a.teacher_id = $1
      AND ($2::text IS NULL OR strpos(lower(a.title || ' ' || COALESCE(s.content->>'title','')), lower($2)) > 0)
      AND ($3::text IS NULL OR EXISTS (SELECT FROM classroom_assignment_targets t JOIN classrooms c
        ON c.id = t.classroom_id AND c.teacher_id = a.teacher_id WHERE t.assignment_id = a.id AND t.classroom_id = $3))
      AND ($4::text IS NULL OR ${statusSql} = $4)
    ORDER BY a.published_at DESC, a.id DESC LIMIT $5 OFFSET $6`,
  [teacherId, query.q || null, query.classroom ?? null, query.status ?? null, TEACHER_PAGE_SIZE + 1, (query.page - 1) * TEACHER_PAGE_SIZE]);
  const page = rows.slice(0, TEACHER_PAGE_SIZE);
  const cohort = await scanAssignments(tx, teacherId, page.map(row => row.id));
  const assignments = page.map(row => {
    const authorized = cohort.filter(item => item.assignment_id === row.id);
    const members = authorized.map(submissionView);
    if (members.length < ANALYTICS_MINIMUM || members.length > ANALYTICS_MAX) return { ...assignmentView(row), summary: null };
    return { ...assignmentView(row), summary: { participants: members.length,
      submitted: authorized.filter(item => item.ever_submitted).length,
      latestFinalized: authorized.filter(item => item.latest_finalized).length,
      active: authorized.filter(item => item.active).length,
      graded: members.filter(item => item.score !== null).length, ...progress(members) } };
  });
  await recheckTeacherExamConsent(tx, teacherId, cohort);
  return { assignments, hasMore: rows.length > TEACHER_PAGE_SIZE && query.page < 100, page: query.page };
}

type AttemptMetric = {
  participation_id: string; id: string; attempt_number: number; started_at: ExamTime; submitted_at: ExamTime | null;
  submission_reason: string | null; retake: boolean; graded: boolean; event_type: string | null;
  interruption_count: number; questions: { id: string; number: number; awarded: number; possible: number }[] | null;
};
const round = (value: number) => Math.round(value * 100) / 100;

export function computeTeacherStats(rows: TeacherSubmission[], attempts: AttemptMetric[]): ExamStatistics {
  const scored = rows.flatMap(row => row.score && row.score.possible > 0 ? [row.score.awarded / row.score.possible * 100] : [])
    .sort((a, b) => a - b);
  const average = (values: number[]) => values.reduce((total, value) => total + value, 0) / values.length;
  const median = (values: number[]) => (values[Math.floor((values.length - 1) / 2)]! + values[Math.floor(values.length / 2)]!) / 2;
  const distribution = [0, 0, 0, 0, 0];
  for (const value of scored) {
    const index = Math.min(4, Math.max(0, Math.floor(value / 20)));
    distribution[index] = (distribution[index] ?? 0) + 1;
  }
  const latest = new Map<string, AttemptMetric>();
  for (const attempt of attempts) {
    const prev = latest.get(attempt.participation_id);
    if (attempt.graded && (!prev || attempt.attempt_number > prev.attempt_number)) latest.set(attempt.participation_id, attempt);
  }
  const questionMarks = new Map<string, { number: number; count: number; awarded: number; possible: number }>();
  for (const attempt of latest.values()) {
    for (const question of attempt.questions ?? []) {
      if (question.possible <= 0) continue;
      const q = questionMarks.get(question.id) ?? { number: question.number, count: 0, awarded: 0, possible: 0 };
      q.count++;
      q.awarded += question.awarded;
      q.possible += question.possible;
      questionMarks.set(question.id, q);
    }
  }
  const timings = attempts.filter(item => item.submission_reason === "normal" && item.submitted_at)
    .sort((a, b) => b.attempt_number - a.attempt_number);
  const timedByStudent = new Map<string, number>();
  for (const item of timings) if (!timedByStudent.has(item.participation_id)) {
    timedByStudent.set(item.participation_id, Math.max(0, (+new Date(item.submitted_at!) - +new Date(item.started_at)) / 1000));
  }
  const events: Record<string, number> = {};
  const observed = attempts.filter(item => item.event_type);
  for (const item of observed) if (item.event_type) events[item.event_type] = (events[item.event_type] ?? 0) + 1;
  const interrupted = attempts.filter(item => item.interruption_count > 0);
  const retakes = attempts.filter(item => item.retake);
  const contributors = (items: AttemptMetric[]) => new Set(items.map(item => item.participation_id)).size;
  const participated = rows.filter(item => item.attemptId).length;
  const completed = contributors(attempts.filter(item => item.submitted_at !== null));
  return {
    participants: rows.length, participationRate: round(100 * participated / rows.length),
    completionRate: round(100 * completed / rows.length),
    completion: { submitted: completed, latestFinalized: rows.filter(row => row.submittedAt !== null).length,
      active: rows.filter(row => row.attemptId && !row.submittedAt).length, graded: scored.length },
    counts: counts(rows), progress: progress(rows),
    gradedAttempts: scored.length >= ANALYTICS_MINIMUM ? attempts.filter(item => item.graded).length : null,
    scoredStudents: scored.length >= ANALYTICS_MINIMUM ? scored.length : null,
    scores: scored.length >= ANALYTICS_MINIMUM ? {
      average: round(average(scored)), median: round(median(scored)),
      lowest: round(scored[0]!), highest: round(scored.at(-1)!), distribution,
    } : null,
    completionTime: timedByStudent.size >= ANALYTICS_MINIMUM ?
      { samples: timedByStudent.size, seconds: round(average([...timedByStudent.values()])) } : null,
    questions: [...questionMarks].map(([id, q]) => ({
      id, number: q.number, students: q.count >= ANALYTICS_MINIMUM ? q.count : null, percent: q.count >= ANALYTICS_MINIMUM ? round(q.awarded * 100 / q.possible) : null,
    })).sort((a, b) => a.number - b.number),
    incidents: contributors(observed) >= ANALYTICS_MINIMUM ? Object.fromEntries(Object.entries(events).filter(([event]) =>
      contributors(observed.filter(item => item.event_type === event)) >= ANALYTICS_MINIMUM)) : null,
    interruptions: contributors(interrupted) >= ANALYTICS_MINIMUM ?
      interrupted.reduce((sum, item) => sum + item.interruption_count, 0) : null,
    retakeAttempts: contributors(retakes) >= ANALYTICS_MINIMUM ? retakes.length : null,
  };
}

export async function teacherExamOverview(tx: ExamTransaction, teacherId: string, assignmentId: string) {
  const assignment = await ownedTeacherExam(tx, teacherId, assignmentId);
  const cohort = await scanAssignments(tx, teacherId, [assignmentId]);
  const { rows: actions } = await tx.query<{ action: string; recorded_at: ExamTime }>(
    "SELECT action, recorded_at FROM exam_assignment_actions WHERE assignment_id = $1 ORDER BY recorded_at DESC, id DESC LIMIT 25", [assignmentId],
  );
  let metrics: ExamStatistics | null = null;
  let suppression: "small-cohort" | "report-limit" | null = cohort.length < ANALYTICS_MINIMUM
    ? "small-cohort" : cohort.length > ANALYTICS_MAX ? "report-limit" : null;
  if (!suppression) {
    const { rows: attempts } = await tx.query<AttemptMetric>(
      `SELECT x.participation_id, x.id, x.attempt_number, x.started_at, x.submitted_at, x.submission_reason,
         x.retake_grant_id IS NOT NULL AS retake, r.attempt_id IS NOT NULL AS graded,
         (SELECT i.event_type FROM exam_integrity_incidents i WHERE i.attempt_id = x.id AND i.action = 'finalized') AS event_type,
         (SELECT count(*)::int FROM exam_interruptions t WHERE t.attempt_id = x.id) AS interruption_count,
         (SELECT jsonb_agg(jsonb_build_object('id', q.value->>'id', 'number', q.ordinality,
            'awarded', q.value#>'{evaluation,marksAwarded}', 'possible', q.value#>'{evaluation,maxMarks}'))
            FROM jsonb_array_elements(r.grading_payload->'questions') WITH ORDINALITY q(value, ordinality)) AS questions
        FROM exam_attempts x JOIN jsonb_to_recordset($1::jsonb) AS scope(id uuid, consent_id uuid)
          ON scope.id = x.participation_id AND scope.consent_id = x.consent_id
        LEFT JOIN exam_results r ON r.attempt_id = x.id AND x.state = 'finalized'
        WHERE x.assignment_id = $2 ORDER BY x.participation_id, x.attempt_number LIMIT $3`,
      [JSON.stringify(cohort.map(({ id, consent_id }) => ({ id, consent_id }))), assignmentId, METRICS_ATTEMPT_MAX + 1],
    );
    if (attempts.length > METRICS_ATTEMPT_MAX) suppression = "report-limit";
    else metrics = computeTeacherStats(cohort.map(submissionView), attempts);
  }
  await recheckTeacherExamConsent(tx, teacherId, cohort);
  return { assignment: assignmentView(assignment), metrics, suppression,
    actions: actions.map(action => ({ action: action.action, at: examIso(action.recorded_at) })) };
}
