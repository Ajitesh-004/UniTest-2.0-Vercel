import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { CLASSROOM_CONSENT_POLICY_VERSION } from "@/lib/classrooms/consent";
import { EnrollmentSchema } from "@/lib/schemas";
import { examPaperSnapshotSchema } from "./publication";
import type { ExamTransaction } from "./publication-store";
import type { SubmitExam } from "./completion-contracts";
import { completionSchemaReady, finalizeLockedExam, type FinalizerRow } from "./finalizer";
import { integrityReasons, integritySchemaReady } from "./integrity-store";
import type { IntegrityIncident } from "./integrity-contracts";
import { contactState, recordExamInterruption, recoverySchemaReady, touchExamContact } from "./recovery-store";
import { EXAM_ATTACHMENT_COUNT, EXAM_ATTACHMENT_TOTAL, EXAM_MAX_RECOVERIES, EXAM_RETAKE_CAP_MS, type ExamAttachmentInput, type ExamHeartbeat } from "./recovery-contracts";
import { studentRetakes } from "./retake-store";
import { validateExamImage } from "./exam-image";
import {
  EXAM_CONSENT_VERSION, EXAM_RULES_VERSION, examAnswerSchema,
  type AnswerSave, type AttemptStart, type ConsentAction, type StudentAssignment, type StudentExamAttempt,
  type WriterClaim,
} from "./student-contracts";

export const EXAM_ATTEMPT_SCHEMA_VERSION = "003_exam_attempt_foundations";
export class ExamStudentError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 503, readonly code: string,
    readonly currentRevision?: number) {
    super(message);
  }
}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
type Time = Date | string;
const iso = (time: Time) => new Date(time).toISOString();

async function studentAccess(tx: ExamTransaction, studentId: string, mutation = false) {
  const { rows: [student] } = await tx.query<{ verified: boolean; ready: boolean }>(
    `SELECT email_verified AS verified,
       EXISTS (SELECT FROM schema_migrations WHERE version = $2) AS ready
       FROM users WHERE uid = $1 AND role = 'student'${mutation ? " FOR SHARE" : ""}`,
    [studentId, EXAM_ATTEMPT_SCHEMA_VERSION],
  );
  if (!student?.verified) throw new ExamStudentError("Verified student account required.", 403, "STUDENT_REQUIRED");
  if (!student.ready) throw new ExamStudentError("Assigned examination storage is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
  if (mutation) {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`unitest-exam-student:${studentId}`]);
  }
}

async function databaseTime(tx: ExamTransaction) {
  const { rows: [clock] } = await tx.query<{ now: Time }>("SELECT clock_timestamp() AS now");
  if (!clock) throw new ExamStudentError("The examination clock is unavailable.", 503, "EXAM_CLOCK_UNAVAILABLE");
  return new Date(clock.now);
}

function missing(): never {
  throw new ExamStudentError("Assigned examination not found.", 404, "EXAM_NOT_FOUND");
}

type Membership = {
  classroom_id: string;
  classroom_name: string;
  teacher_id: string;
  enrollment: unknown;
};

function enrollmentData(row: Membership, studentId: string) {
  const parsed = EnrollmentSchema.safeParse(row.enrollment);
  if (!parsed.success || parsed.data.classroomId !== row.classroom_id ||
      parsed.data.teacherId !== row.teacher_id || parsed.data.studentId !== studentId) return null;
  return parsed.data;
}

function currentSharing(row: NonNullable<ReturnType<typeof enrollmentData>>) {
  return row.consent?.granted && row.consent.policyVersion === CLASSROOM_CONSENT_POLICY_VERSION
    ? row.consent : null;
}

type Participation = { id: string; classroom_id: string };
type Consent = {
  id: string;
  classroom_id: string;
  enrollment_instance_id: string;
  classroom_consent_id: string;
  exam_consent_policy_version: number;
  rules_policy_version: number;
};
function consentMatches(consent: Consent, enrollment: NonNullable<ReturnType<typeof enrollmentData>>) {
  return consent.classroom_id === enrollment.classroomId && consent.enrollment_instance_id === enrollment.id &&
    consent.classroom_consent_id === currentSharing(enrollment)?.id &&
    consent.exam_consent_policy_version === EXAM_CONSENT_VERSION && consent.rules_policy_version === EXAM_RULES_VERSION;
}

type DiscoveryRow = Membership & {
  id: string;
  title: string;
  teacher_name: string;
  instructions: string;
  available_at: Time;
  closes_at: Time;
  duration_seconds: number;
  question_count: number;
  max_marks: string;
  max_attempts: number;
  state: string;
  now: Time;
  participation_id: string | null;
  bound_classroom_id: string | null;
  consent_id: string | null;
  consent_classroom_id: string | null;
  enrollment_instance_id: string | null;
  classroom_consent_id: string | null;
  exam_consent_policy_version: number | null;
  rules_policy_version: number | null;
  used: number;
  active_attempt_id: string | null;
  active_enrollment_id: string | null;
  active_deadline: Time | null;
};

export async function discoverAssignments(tx: ExamTransaction, studentId: string, assignmentId?: string) {
  await studentAccess(tx, studentId);
  const { rows } = await tx.query<DiscoveryRow>(
    `WITH eligible AS (
       SELECT a.id
       FROM classroom_assignments a
       WHERE a.state <> 'cancelled' AND ($2::uuid IS NULL OR a.id = $2)
         AND EXISTS (SELECT FROM classroom_assignment_targets t JOIN enrollments e
           ON e.classroom_id = t.classroom_id AND e.student_id = $1 WHERE t.assignment_id = a.id)
       ORDER BY a.closes_at DESC, a.id DESC LIMIT 100
     )
     SELECT a.id, a.title, a.teacher_id, a.instructions, a.available_at, a.closes_at, a.duration_seconds,
       a.max_attempts, a.state, s.question_count, s.max_marks, clock_timestamp() AS now,
       COALESCE(u.data ->> 'fullName', c.data ->> 'teacherName', 'Teacher') AS teacher_name,
       c.id AS classroom_id, COALESCE(c.data ->> 'name', 'Classroom') AS classroom_name, e.data AS enrollment,
       p.id AS participation_id, p.classroom_id AS bound_classroom_id, pc.id AS consent_id,
       pc.classroom_id AS consent_classroom_id,
       pc.enrollment_instance_id, pc.classroom_consent_id, pc.exam_consent_policy_version, pc.rules_policy_version,
       (SELECT count(*)::integer FROM exam_attempts x WHERE x.participation_id = p.id AND x.retake_grant_id IS NULL) AS used,
       active.id AS active_attempt_id, ac.enrollment_instance_id AS active_enrollment_id, active.deadline_at AS active_deadline
     FROM eligible
     JOIN classroom_assignments a USING (id)
     JOIN exam_paper_snapshots s ON s.id = a.snapshot_id
     JOIN users u ON u.uid = a.teacher_id
     JOIN classroom_assignment_targets t ON t.assignment_id = a.id
     JOIN classrooms c ON c.id = t.classroom_id
     JOIN enrollments e ON e.classroom_id = c.id AND e.student_id = $1
     LEFT JOIN exam_participations p ON p.assignment_id = a.id AND p.student_id = $1
     LEFT JOIN exam_participation_consents pc ON pc.participation_id = p.id AND pc.withdrawn_at IS NULL
     LEFT JOIN exam_attempts active ON active.participation_id = p.id
       AND active.state IN ('in_progress', 'interrupted')
     LEFT JOIN exam_participation_consents ac ON ac.id = active.consent_id
     ORDER BY a.closes_at DESC, a.id DESC, c.id`,
    [studentId, assignmentId ?? null],
  );
  const assignments = new Map<string, StudentAssignment>();
  for (const row of rows) {
    const enrollment = enrollmentData(row, studentId);
    if (!enrollment) continue;
    let assignment = assignments.get(row.id);
    if (!assignment) {
      assignment = {
        id: row.id, title: row.title, teacherName: row.teacher_name, instructions: row.instructions,
        availableAt: iso(row.available_at), closesAt: iso(row.closes_at), durationMinutes: row.duration_seconds / 60,
        questionCount: row.question_count, maxMarks: Number(row.max_marks),
        remainingAttempts: Math.max(0, row.max_attempts - row.used), classrooms: [],
        status: row.state !== "published" || new Date(row.now) >= new Date(row.closes_at) ? "closed"
          : new Date(row.now) < new Date(row.available_at) ? "upcoming" : "available",
        boundClassroomId: row.used || row.consent_id ? row.bound_classroom_id : null, consent: null, activeAttemptId: null,
      };
      assignments.set(row.id, assignment);
    }
    assignment.classrooms.push({
      id: row.classroom_id, name: row.classroom_name, sharingEnabled: Boolean(currentSharing(enrollment)),
    });
    if (row.bound_classroom_id === row.classroom_id) {
      if (row.consent_id) {
        assignment.consent = {
          id: row.consent_id,
          current: consentMatches({
            id: row.consent_id, classroom_id: row.consent_classroom_id ?? "", enrollment_instance_id: row.enrollment_instance_id ?? "",
            classroom_consent_id: row.classroom_consent_id ?? "",
            exam_consent_policy_version: row.exam_consent_policy_version ?? 0, rules_policy_version: row.rules_policy_version ?? 0,
          }, enrollment),
        };
      }
      if (row.active_attempt_id && row.active_enrollment_id === enrollment.id) {
        assignment.activeAttemptId = row.active_attempt_id;
        if (row.active_deadline && new Date(row.active_deadline) > new Date(row.now)) assignment.status = "in_progress";
      }
    }
  }
  if (assignmentId && !assignments.size) missing();
  const retakes = await studentRetakes(tx, studentId, [...assignments.keys()]);
  return [...assignments.values()].map(assignment => ({ ...assignment, retake: retakes.get(assignment.id) }));
}

async function targetedEnrollment(tx: ExamTransaction, studentId: string, assignmentId: string, classroomId: string) {
  const { rows: [row] } = await tx.query<Membership>(
    `SELECT t.classroom_id, t.teacher_id, '' AS classroom_name, e.data AS enrollment
       FROM classroom_assignment_targets t JOIN enrollments e ON e.classroom_id = t.classroom_id AND e.student_id = $1
      WHERE t.assignment_id = $2 AND t.classroom_id = $3 FOR SHARE OF e`, [studentId, assignmentId, classroomId],
  );
  const enrollment = row && enrollmentData(row, studentId);
  if (!enrollment) missing();
  return enrollment;
}

async function participationFor(tx: ExamTransaction, studentId: string, assignmentId: string) {
  const { rows: [participation] } = await tx.query<Participation>(
    "SELECT id, classroom_id FROM exam_participations WHERE assignment_id = $1 AND student_id = $2", [assignmentId, studentId],
  );
  return participation;
}

async function latestConsent(tx: ExamTransaction, participationId: string) {
  const { rows: [consent] } = await tx.query<Consent>(
    `SELECT id, classroom_id, enrollment_instance_id, classroom_consent_id, exam_consent_policy_version, rules_policy_version
       FROM exam_participation_consents WHERE participation_id = $1 AND withdrawn_at IS NULL`, [participationId],
  );
  return consent;
}

export async function changeExamConsent(tx: ExamTransaction, studentId: string, assignmentId: string, input: ConsentAction) {
  await studentAccess(tx, studentId, true);
  const enrollment = await targetedEnrollment(tx, studentId, assignmentId, input.classroomId);
  const participation = await participationFor(tx, studentId, assignmentId);

  const active = participation ? await latestConsent(tx, participation.id) : undefined;
  if ((active?.id ?? null) !== input.expectedConsentId) {
    throw new ExamStudentError("Examination consent changed. Reload and try again.", 409, "EXAM_CONSENT_CHANGED");
  }
  const now = await databaseTime(tx);
  if (input.action === "grant") {
    const sharing = currentSharing(enrollment);
    if (!sharing) throw new ExamStudentError("Allow classroom sharing before granting examination consent.", 403, "CLASSROOM_CONSENT_REQUIRED");
    const { rows: [assignment] } = await tx.query<{ id: string }>(
      `SELECT id FROM classroom_assignments WHERE id = $1 AND state = 'published' AND closes_at > $2 FOR SHARE`, [assignmentId, now],
    );
    if (!assignment) throw new ExamStudentError("This examination is closed.", 409, "EXAM_CLOSED");
    if (active && consentMatches(active, enrollment)) return { consentId: active.id };
    const participationId = participation?.id ?? randomUUID();
    if (!participation) {
      await tx.query("INSERT INTO exam_participations (id, assignment_id, classroom_id, student_id) VALUES ($1, $2, $3, $4)",
        [participationId, assignmentId, input.classroomId, studentId]);
    } else if (participation.classroom_id !== input.classroomId) {
      const { rows: [prior] } = await tx.query<{ started: boolean }>(
        "SELECT EXISTS (SELECT FROM exam_attempts WHERE participation_id = $1) AS started", [participationId],
      );
      if (active || prior?.started) throw new ExamStudentError("This assignment is bound to your original classroom.", 409, "EXAM_CLASSROOM_BOUND");
      await tx.query("UPDATE exam_participations SET classroom_id = $2 WHERE id = $1", [participationId, input.classroomId]);
    }
    if (active) {
      await tx.query("UPDATE exam_participation_consents SET withdrawn_at = $2 WHERE id = $1", [active.id, now]);
    }
    const consentId = randomUUID();
    await tx.query(
      `INSERT INTO exam_participation_consents
        (id, participation_id, classroom_id, enrollment_instance_id, classroom_consent_id,
         exam_consent_policy_version, rules_policy_version, acknowledged_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [consentId, participationId, input.classroomId, enrollment.id, sharing.id, input.consentVersion, input.rulesVersion, now],
    );
    return { consentId };
  }
  if (participation?.classroom_id !== input.classroomId) missing();
  await tx.query("UPDATE exam_participation_consents SET withdrawn_at = $2 WHERE id = $1", [input.expectedConsentId, now]);
  return { consentId: null };
}

export type ExamSnapshot = {
  schema_version: number;
  source_revision: string;
  content: unknown;
  question_count: number;
  max_marks: string;
};
export function readExamSnapshot(row: ExamSnapshot) {
  const parsed = examPaperSnapshotSchema.safeParse(row.content);
  if (row.schema_version !== 1 || !parsed.success ||
      hash(JSON.stringify(parsed.data)) !== row.source_revision ||
      parsed.data.questions.length !== row.question_count || parsed.data.totalMarks !== Number(row.max_marks)) {
    throw new ExamStudentError("The published paper is unavailable.", 409, "EXAM_SNAPSHOT_INVALID");
  }
  const ids = parsed.data.questions.map(question => question.id);
  if (new Set(ids).size !== ids.length || ids.some(id => id.length > 256)) {
    throw new ExamStudentError("The published paper contains invalid question identifiers.", 409, "EXAM_SNAPSHOT_INVALID");
  }
  return parsed.data;
}

function safeQuestions(row: ExamSnapshot): StudentExamAttempt["questions"] {
  return readExamSnapshot(row).questions.map(question => ({
    id: question.id, type: question.type, text: question.questionText, maxMarks: question.maxMarks,
    options: question.type === "mcq" || question.type === "true_false"
      ? (question.type === "true_false" && !question.options.length ? ["True", "False"] : question.options)
          .map((text, index) => ({ id: `option-${index + 1}`, text })) : [],
  }));
}

type AttemptRow = {
  id: string;
  assignment_id: string;
  classroom_id: string;
  deadline_at: Time;
  started_at: Time;
  state: "in_progress" | "interrupted" | "finalized";
  lease_epoch: string;
  answer_revision: string;
  writer_token_hash: string;
  enrollment_instance_id: string;
  last_seen_at: Time;
  recovery_count: number;
  title: string;
  instructions: string;
} & ExamSnapshot & FinalizerRow;

async function ownedAttempt(tx: ExamTransaction, studentId: string, attemptId: string, write = false) {
  const { rows: [attempt] } = await tx.query<AttemptRow>(
    `SELECT x.id, x.assignment_id, p.classroom_id, x.deadline_at, x.started_at, x.state,
       x.lease_epoch, x.answer_revision, x.writer_token_hash, consent.enrollment_instance_id, x.last_seen_at,
       COALESCE((to_jsonb(x)->>'recovery_count')::integer, 0) AS recovery_count,
       a.title, a.instructions, a.closes_at, x.submitted_at, x.submission_reason,
       s.schema_version, s.source_revision, s.content, s.question_count, s.max_marks
       FROM exam_attempts x JOIN exam_participations p ON p.id = x.participation_id
       JOIN exam_participation_consents consent ON consent.id = x.consent_id
       JOIN classroom_assignments a ON a.id = x.assignment_id JOIN exam_paper_snapshots s ON s.id = x.snapshot_id
       WHERE x.student_id = $1 AND x.id = $2 AND p.classroom_id = consent.classroom_id
       ${write ? "FOR UPDATE OF x" : "FOR SHARE OF x"}`,
    [studentId, attemptId],
  );
  if (!attempt) missing();
  const enrollment = await targetedEnrollment(tx, studentId, attempt.assignment_id, attempt.classroom_id);
  if (enrollment.id !== attempt.enrollment_instance_id) missing();
  return attempt;
}

function attemptState(attempt: AttemptRow, now: Date): StudentExamAttempt["state"] {
  if (attempt.state === "finalized") return "finalized";
  return now >= new Date(attempt.deadline_at) ? "expired" : attempt.state;
}

function requireLive(attempt: AttemptRow, now: Date) {
  if (attemptState(attempt, now) !== "in_progress") {
    throw new ExamStudentError("This examination no longer accepts changes.", 409, "EXAM_ATTEMPT_CLOSED");
  }
}

async function attemptView(tx: ExamTransaction, attempt: AttemptRow, now: Date, reveal = true): Promise<StudentExamAttempt> {
  const recovery = await recoverySchemaReady(tx);
  const terminal = attemptState(attempt, now);
  const contact = recovery && terminal !== "finalized" && terminal !== "expired" ? contactState(attempt, now) : undefined;
  const state = contact?.state ?? terminal;
  const answers: StudentExamAttempt["answers"] = [];
  let attachments: string[] | undefined;
  if (state === "in_progress" && reveal) {
    const { rows } = await tx.query<{ question_id: string; value: unknown }>(
      "SELECT question_id, value FROM exam_answers WHERE attempt_id = $1", [attempt.id],
    );
    for (const row of rows) answers.push({ questionId: row.question_id, answer: examAnswerSchema.parse(row.value) });
    if (recovery) {
      const { rows: stored } = await tx.query<{ question_id: string }>(
        "SELECT question_id FROM exam_answer_attachments WHERE attempt_id = $1", [attempt.id],
      );
      attachments = stored.map(item => item.question_id);
    }
  }
  return {
    id: attempt.id, assignmentId: attempt.assignment_id, title: attempt.title, instructions: attempt.instructions,
    state, startedAt: iso(attempt.started_at), deadlineAt: iso(attempt.deadline_at), serverNow: now.toISOString(),
    leaseEpoch: Number(attempt.lease_epoch), answerRevision: Number(attempt.answer_revision),
    questions: state === "in_progress" && reveal ? safeQuestions(attempt) : [], answers,
    contact, attachments, recoveriesRemaining: recovery ? EXAM_MAX_RECOVERIES - attempt.recovery_count : undefined,
  };
}

export async function getExamAttempt(tx: ExamTransaction, studentId: string, attemptId: string) {
  await studentAccess(tx, studentId);
  const attempt = await ownedAttempt(tx, studentId, attemptId);
  return attemptView(tx, attempt, await databaseTime(tx), !await integritySchemaReady(tx));
}

export async function startExamAttempt(tx: ExamTransaction, studentId: string, assignmentId: string,
  input: AttemptStart, preflightAccepted = false, hostedAdmission?: { admissionOpen: boolean; maxActive: number }) {
  await studentAccess(tx, studentId, true);
  const integrityRequired = await integritySchemaReady(tx);
  if (integrityRequired && !preflightAccepted) {
    throw new ExamStudentError("Enter fullscreen and acknowledge the current examination rules first.", 403, "EXAM_PREFLIGHT_REQUIRED");
  }
  const enrollment = await targetedEnrollment(tx, studentId, assignmentId, input.classroomId);
  const participation = await participationFor(tx, studentId, assignmentId);
  if (!participation || participation.classroom_id !== input.classroomId) {
    throw new ExamStudentError("Acknowledge the examination rules and sharing first.", 403, "EXAM_CONSENT_REQUIRED");
  }
  const { rows: [prior] } = await tx.query<{ id: string; consent_id: string; retake_grant_id: string | null }>(
    "SELECT id, consent_id, retake_grant_id FROM exam_attempts WHERE participation_id = $1 AND start_key = $2", [participation.id, input.startKey],
  );
  if (prior) {
    if (prior.consent_id !== input.consentId || prior.retake_grant_id !== (input.retakeGrantId ?? null)) {
      throw new ExamStudentError("The start key is already in use.", 409, "EXAM_START_CONFLICT");
    }
    const attempt = await ownedAttempt(tx, studentId, prior.id, true);
    const writerAccepted = attempt.writer_token_hash === hash(input.writerKey);
    return { attempt: await attemptView(tx, attempt, await databaseTime(tx), !integrityRequired || writerAccepted),
      replayed: true, writerAccepted };
  }

  if (hostedAdmission && !hostedAdmission.admissionOpen) {
    throw new ExamStudentError("New examination attempts are paused.", 503, "EXAM_ADMISSION_CLOSED");
  }

  const consent = await latestConsent(tx, participation.id);
  if (!consent || consent.id !== input.consentId || !consentMatches(consent, enrollment)) {
    throw new ExamStudentError("Grant current classroom and examination consent before starting.", 403, "EXAM_CONSENT_REQUIRED");
  }

  if (hostedAdmission) {
    // Serialize new starts before reading the deadline clock. The next statement
    // gets a fresh READ COMMITTED snapshot after the previous holder commits.
    const { rows: [transaction] } = await tx.query<{ isolation: string }>(
      `SELECT current_setting('transaction_isolation') AS isolation,
         pg_advisory_xact_lock(hashtextextended('unitest-hosted-exam-admission', 0))`,
    );
    if (transaction?.isolation !== "read committed") {
      throw new ExamStudentError("Examination admission is unavailable.", 503, "EXAM_ADMISSION_UNAVAILABLE");
    }
    const { rows: [capacity] } = await tx.query<{ available: boolean }>(
      "SELECT count(*) < $1::integer AS available FROM exam_attempts WHERE state <> 'finalized'",
      [hostedAdmission.maxActive],
    );
    if (!capacity?.available) {
      throw new ExamStudentError("The examination pilot is at capacity. Try again shortly.", 503, "EXAM_CAPACITY");
    }
  }

  await tx.query(
    `SELECT g.id FROM classroom_assignments a JOIN exam_paper_snapshots s ON s.id = a.snapshot_id
       JOIN exam_disclosure_groups g ON g.id = s.group_id
       WHERE a.id = $1 ${input.retakeGrantId ? "FOR UPDATE OF g" : "FOR SHARE OF g"}`, [assignmentId],
  );
  const { rows: [assignment] } = await tx.query<ExamSnapshot & {
    id: string; snapshot_id: string; state: string; sealed_at: Time | null;
    available_at: Time; closes_at: Time; duration_seconds: number; max_attempts: number; authorization_cap_at: Time;
  }>(
    `SELECT a.id, a.snapshot_id, a.state, a.available_at, a.closes_at, a.duration_seconds, a.max_attempts, g.sealed_at, g.authorization_cap_at,
       s.schema_version, s.source_revision, s.content, s.question_count, s.max_marks
       FROM classroom_assignments a JOIN exam_paper_snapshots s ON s.id = a.snapshot_id
       JOIN exam_disclosure_groups g ON g.id = s.group_id
       WHERE a.id = $1 FOR SHARE OF a`, [assignmentId],
  );
  if (!assignment) missing();
  const now = await databaseTime(tx);
  if (assignment.state !== "published" || assignment.sealed_at || now < new Date(assignment.available_at) ||
      (!input.retakeGrantId && now >= new Date(assignment.closes_at))) {
    throw new ExamStudentError("This examination is outside its start window.", 409, "EXAM_WINDOW_CLOSED");
  }
  const { rows: [existing] } = await tx.query<{ used: number; latest: number; active: boolean }>(
    `SELECT (SELECT count(*)::integer FROM exam_attempts WHERE participation_id = $1 AND retake_grant_id IS NULL) AS used,
       (SELECT COALESCE(max(attempt_number), 0) FROM exam_attempts WHERE participation_id = $1) AS latest,
       EXISTS (SELECT FROM exam_attempts WHERE student_id = $2 AND state <> 'finalized') AS active`,
    [participation.id, studentId],
  );
  if (!existing || (!input.retakeGrantId && existing.used >= assignment.max_attempts)) {
    throw new ExamStudentError("No attempts remain.", 409, "EXAM_ATTEMPTS_EXHAUSTED");
  }
  if (existing.active) throw new ExamStudentError("There is already an active examination attempt.", 409, "EXAM_ACTIVE");
  safeQuestions(assignment);
  let cutoff = +new Date(assignment.closes_at);
  if (input.retakeGrantId) {
    if (!await recoverySchemaReady(tx)) throw new ExamStudentError("Retake storage is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
    const cap = new Date(Math.min(+new Date(assignment.authorization_cap_at), cutoff + EXAM_RETAKE_CAP_MS));
    const { rows: [grant] } = await tx.query<{ expires_at: Time }>(
      `UPDATE exam_retake_grants SET remaining_attempts = remaining_attempts - 1
       WHERE id = $1 AND participation_id = $2 AND consent_id = $3 AND assignment_id = $4
         AND student_id = $5 AND revoked_at IS NULL AND remaining_attempts > 0
         AND valid_from <= $6 AND least(expires_at, $7::timestamptz) > $6
       RETURNING expires_at`, [input.retakeGrantId, participation.id, consent.id, assignmentId, studentId, now, cap],
    );
    if (!grant) throw new ExamStudentError("This retake grant is no longer available.", 409, "EXAM_RETAKE_UNAVAILABLE");
    cutoff = Math.min(+new Date(grant.expires_at), +cap);
  }
  const deadline = new Date(Math.min(cutoff, +now + assignment.duration_seconds * 1000));
  const id = randomUUID();
  await tx.query(
    `INSERT INTO exam_attempts (id, participation_id, assignment_id, student_id, snapshot_id, consent_id, attempt_number,
       state, started_at, deadline_at, last_seen_at, start_key, writer_token_hash, retake_grant_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'in_progress', $8, $9, $8, $10, $11, $12)`,
    [id, participation.id, assignmentId, studentId, assignment.snapshot_id, consent.id, existing.latest + 1,
      now, deadline, input.startKey, hash(input.writerKey), input.retakeGrantId ?? null],
  );
  return {
    attempt: await attemptView(tx, await ownedAttempt(tx, studentId, id), now), replayed: false, writerAccepted: true,
  };
}

export async function claimExamWriter(tx: ExamTransaction, studentId: string, attemptId: string, input: WriterClaim) {
  await studentAccess(tx, studentId, true);
  const attempt = await ownedAttempt(tx, studentId, attemptId, true);
  if (await integritySchemaReady(tx)) {
    throw new ExamStudentError("Reopening a monitored attempt or replacing its writer is unavailable.", 409, "EXAM_RECOVERY_REQUIRED");
  }
  const now = await databaseTime(tx);
  requireLive(attempt, now);
  const writerHash = hash(input.writerKey);
  if (attempt.writer_token_hash === writerHash) return attemptView(tx, attempt, now);
  if (Number(attempt.lease_epoch) !== input.expectedEpoch) {
    throw new ExamStudentError("Another session is editing this attempt. Reopen before taking over.", 409, "EXAM_WRITER_CHANGED");
  }
  await tx.query("UPDATE exam_attempts SET writer_token_hash = $2, lease_epoch = lease_epoch + 1 WHERE id = $1", [attemptId, writerHash]);
  return attemptView(tx, { ...attempt, lease_epoch: String(input.expectedEpoch + 1) }, now);
}

export async function saveExamAnswer(tx: ExamTransaction, studentId: string, attemptId: string, input: AnswerSave) {
  await studentAccess(tx, studentId, true);
  const attempt = await ownedAttempt(tx, studentId, attemptId, true);
  const now = await databaseTime(tx);
  requireLive(attempt, now);
  const recovery = await recoverySchemaReady(tx);
  if (recovery) {
    requireConnected(attempt, now);
    requireWriter(attempt, input);
    const revision = Number(attempt.answer_revision);
    if (input.expectedRevision <= revision) {
      const { rows: [acknowledged] } = await tx.query<{ updated_at: Time }>(
        "SELECT updated_at FROM exam_answers WHERE attempt_id = $1 AND question_id = $2 AND value = $3::jsonb",
        [attempt.id, input.questionId, JSON.stringify(input.answer)],
      );
      if (acknowledged) return { revision, savedAt: iso(acknowledged.updated_at), contact: await touchExamContact(tx, attempt, now) };
    }
  }
  const saved = await writeAnswer(tx, attempt, now, input);
  const contact = recovery ? await touchExamContact(tx, attempt, now) : undefined;
  return { ...saved, ...(contact ? { contact } : {}) };
}

function requireWriter(attempt: AttemptRow, input: Pick<AnswerSave, "leaseEpoch" | "writerKey">) {
  if (Number(attempt.lease_epoch) !== input.leaseEpoch || attempt.writer_token_hash !== hash(input.writerKey)) {
    throw new ExamStudentError("This session no longer has editing access.", 409, "EXAM_WRITER_CHANGED");
  }
}

async function writeAnswer(tx: ExamTransaction, attempt: AttemptRow, now: Date, input: AnswerSave) {
  requireWriter(attempt, input);
  if (Number(attempt.answer_revision) !== input.expectedRevision) {
    throw new ExamStudentError("An answer changed before this save.", 409, "EXAM_ANSWER_STALE", Number(attempt.answer_revision));
  }
  const question = safeQuestions(attempt).find(item => item.id === input.questionId);
  const answer = input.answer;
  if (!question || (answer.kind === "option" && !question.options.some(option => option.id === answer.optionId)) ||
      (answer.kind === "text" && (question.type === "mcq" || question.type === "true_false"))) {
    throw new ExamStudentError("Invalid answer for this question.", 400, "EXAM_INVALID_ANSWER");
  }
  const revision = input.expectedRevision + 1;
  await tx.query(
    `INSERT INTO exam_answers (attempt_id, question_id, revision, value, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (attempt_id, question_id) DO UPDATE SET revision = EXCLUDED.revision, value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [attempt.id, question.id, revision, JSON.stringify(answer), now],
  );
  await tx.query("UPDATE exam_attempts SET answer_revision = $2 WHERE id = $1", [attempt.id, revision]);
  return { revision, savedAt: now.toISOString() };
}

export async function submitExamAttempt(tx: ExamTransaction, studentId: string, attemptId: string, input: SubmitExam) {
  await studentAccess(tx, studentId, true);
  if (!await completionSchemaReady(tx)) throw new ExamStudentError("Examination completion storage is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
  const prior = await finalizedExamRow(tx, studentId, attemptId);
  if (prior) return finalizeLockedExam(tx, prior, await databaseTime(tx), "normal");
  const attempt = await ownedAttempt(tx, studentId, attemptId, true);
  const now = await databaseTime(tx);
  const recovery = await recoverySchemaReady(tx);
  return finalizeLockedExam(tx, attempt, now, "normal", async () => {
    requireLive(attempt, now);
    if (recovery) requireConnected(attempt, now);
    requireWriter(attempt, input);
    if (input.finalAnswer) await writeAnswer(tx, attempt, now, { ...input.finalAnswer, writerKey: input.writerKey, leaseEpoch: input.leaseEpoch });
  });
}

async function finalizedExamRow(tx: ExamTransaction, studentId: string, attemptId: string) {
  // Historical receipts are personal records and survive leaving a classroom.
  const { rows: [prior] } = await tx.query<FinalizerRow>(
    `SELECT x.id, x.assignment_id, x.state, x.deadline_at, x.submitted_at, x.submission_reason, a.title, a.closes_at
       FROM exam_attempts x JOIN classroom_assignments a ON a.id = x.assignment_id
       WHERE x.id = $1 AND x.student_id = $2 AND x.state = 'finalized'`, [attemptId, studentId],
  );
  return prior;
}

export async function reportExamIncident(tx: ExamTransaction, studentId: string, attemptId: string, input: IntegrityIncident) {
  await studentAccess(tx, studentId, true);
  if (!await integritySchemaReady(tx)) throw new ExamStudentError("Examination integrity storage is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
  const prior = await finalizedExamRow(tx, studentId, attemptId);
  if (prior) return finalizeLockedExam(tx, prior, await databaseTime(tx), "integrity");
  const attempt = await ownedAttempt(tx, studentId, attemptId, true);
  const now = await databaseTime(tx);
  const recovery = await recoverySchemaReady(tx);
  if (attempt.state === "finalized") return finalizeLockedExam(tx, attempt, now, "integrity");
  // A stale writer cannot terminate a live attempt. At expiry the database deadline takes priority.
  const receipt = await finalizeLockedExam(tx, attempt, now, "integrity", async () => {
    if (!recovery) requireLive(attempt, now);
    if (recovery) {
      const contact = contactState(attempt, now);
      if (contact.state === "interrupted" && +now >= Date.parse(contact.recoveryUntil)) {
        throw new ExamStudentError("The recovery window has ended.", 409, "EXAM_RECOVERY_EXPIRED");
      }
    }
    requireWriter(attempt, input);
    if (!input.finalAnswer || (recovery && contactState(attempt, now).state === "interrupted")) return;
    try {
      await writeAnswer(tx, attempt, now, { ...input.finalAnswer, writerKey: input.writerKey, leaseEpoch: input.leaseEpoch });
    } catch (error) {
      // A save may have committed while the event was being delivered. Keep the durable answers.
      if (!(error instanceof ExamStudentError) || !["EXAM_ANSWER_STALE", "EXAM_INVALID_ANSWER"].includes(error.code)) throw error;
    }
  });
  if (receipt.reason === "integrity") {
    await tx.query(
      `INSERT INTO exam_integrity_incidents (
         id, attempt_id, client_event_id, event_type, classification, reason, recorded_at, client_reported_at,
         elapsed_seconds, saved_answer_count, action)
       SELECT $1, $2, $3, $4, 'client_observation', $5, $6, $7, $8, count(*)::integer, 'finalized'
       FROM exam_answers WHERE attempt_id = $2 AND (
         value ->> 'kind' = 'option' OR (value ->> 'kind' = 'text' AND value ->> 'text' ~ '[^[:space:]]')
         ${recovery ? "OR EXISTS (SELECT FROM exam_answer_attachments f WHERE f.attempt_id = $2 AND f.question_id = exam_answers.question_id)" : ""})`,
      [randomUUID(), attemptId, input.clientEventId, input.event, integrityReasons[input.event], now,
        input.clientReportedAt ?? null, Math.max(0, Math.floor((+now - +new Date(attempt.started_at)) / 1000))],
    );
  }
  return receipt;
}

function requireConnected(attempt: AttemptRow, now: Date) {
  if (contactState(attempt, now).state !== "in_progress") {
    throw new ExamStudentError("Connection interrupted. Complete recovery before editing.", 409, "EXAM_CONNECTION_INTERRUPTED");
  }
}

export async function heartbeatExam(tx: ExamTransaction, studentId: string, attemptId: string, input: ExamHeartbeat) {
  await studentAccess(tx, studentId, true);
  const attempt = await ownedAttempt(tx, studentId, attemptId, true);
  const now = await databaseTime(tx);
  if (attempt.state === "finalized" || +now >= +new Date(attempt.deadline_at)) requireLive(attempt, now);
  requireWriter(attempt, input);
  const contact = contactState(attempt, now);
  if (contact.state === "interrupted") {
    await recordExamInterruption(tx, attempt, now);
    return contact;
  }
  return touchExamContact(tx, attempt, now);
}

export async function recoverExam(tx: ExamTransaction, studentId: string, attemptId: string, input: WriterClaim) {
  await studentAccess(tx, studentId, true);
  const attempt = await ownedAttempt(tx, studentId, attemptId, true);
  const now = await databaseTime(tx);
  const epoch = Number(attempt.lease_epoch);
  const writerHash = hash(input.writerKey);
  const contact = contactState(attempt, now);
  if (attempt.state === "finalized" || +now >= +new Date(attempt.deadline_at)) {
    throw new ExamStudentError("This examination is closed.", 409, "EXAM_ATTEMPT_CLOSED");
  }
  if (epoch === input.expectedEpoch + 1 && attempt.writer_token_hash === writerHash && contact.state === "in_progress") {
    return attemptView(tx, attempt, now);
  }
  if (epoch !== input.expectedEpoch) {
    throw new ExamStudentError("This examination already has a different writer.", 409, "EXAM_WRITER_CHANGED");
  }
  if (contact.state !== "interrupted") {
    throw new ExamStudentError("The active tab still owns this attempt. Wait for the recovery window.", 409, "EXAM_RECOVERY_NOT_YET");
  }
  if (+now >= Date.parse(contact.recoveryUntil) || attempt.recovery_count >= EXAM_MAX_RECOVERIES) {
    throw new ExamStudentError("The recovery allowance has ended. Saved answers remain with your attempt.", 409, "EXAM_RECOVERY_EXPIRED");
  }
  await recordExamInterruption(tx, attempt, now);
  await tx.query(`
    UPDATE exam_attempts SET state = 'in_progress', lease_epoch = lease_epoch + 1, writer_token_hash = $2,
      recovery_count = recovery_count + 1, last_seen_at = $3, recovery_until = NULL WHERE id = $1`,
  [attemptId, writerHash, now]);
  await tx.query("UPDATE exam_interruptions SET recovered_at = $3 WHERE attempt_id = $1 AND lease_epoch = $2", [attemptId, epoch, now]);
  return attemptView(tx, { ...attempt, state: "in_progress", lease_epoch: String(epoch + 1),
    last_seen_at: now, recovery_count: attempt.recovery_count + 1 }, now);
}

// Used by legacy regression fixtures to produce historical records. The app role has read-only grants.
export async function changeExamAttachment(tx: ExamTransaction, studentId: string, attemptId: string, input: ExamAttachmentInput) {
  await studentAccess(tx, studentId, true);
  const attempt = await ownedAttempt(tx, studentId, attemptId, true);
  const now = await databaseTime(tx);
  requireLive(attempt, now);
  requireConnected(attempt, now);
  requireWriter(attempt, input);
  const question = safeQuestions(attempt).find(item => item.id === input.questionId);
  if (!question || question.type === "mcq" || question.type === "true_false") {
    throw new ExamStudentError("Handwritten images are available for subjective questions only.", 400, "EXAM_ATTACHMENT_QUESTION");
  }
  const bytes = input.file ? validateExamImage(input.file) : null;
  if (input.file && !bytes) throw new ExamStudentError("Choose a valid JPEG, PNG or WebP image under 2 MiB and within the resolution limit.", 400, "EXAM_ATTACHMENT_INVALID");
  const { rows: [existing] } = await tx.query<{ same: boolean }>(`
    SELECT mime_type = $3 AND content = decode($4, 'base64') AS same
    FROM exam_answer_attachments WHERE attempt_id = $1 AND question_id = $2`,
  [attemptId, input.questionId, input.file?.mimeType ?? "", bytes?.toString("base64") ?? ""]);
  const revision = Number(attempt.answer_revision);
  if (input.expectedRevision <= revision && ((!input.file && !existing) || (input.file && existing?.same))) {
    return { revision, savedAt: now.toISOString(), contact: await touchExamContact(tx, attempt, now) };
  }
  if (revision !== input.expectedRevision) {
    throw new ExamStudentError("An answer changed before the attachment was saved.", 409, "EXAM_ANSWER_STALE");
  }
  if (input.file && bytes) {
    const { rows: [quota] } = await tx.query<{ used: number; count: number }>(`
      SELECT COALESCE(sum(octet_length(content)), 0)::integer AS used, count(*)::integer AS count
      FROM exam_answer_attachments WHERE attempt_id = $1 AND question_id <> $2`, [attemptId, input.questionId]);
    if (!quota || quota.used + bytes.length > EXAM_ATTACHMENT_TOTAL || quota.count >= EXAM_ATTACHMENT_COUNT) {
      throw new ExamStudentError("This attempt has reached its attachment quota.", 400, "EXAM_ATTACHMENT_QUOTA");
    }
    await tx.query(`
      INSERT INTO exam_answers (attempt_id, question_id, revision, value, updated_at)
       VALUES ($1,$2,$3,'{"kind":"blank"}',$4) ON CONFLICT DO NOTHING`,
    [attemptId, input.questionId, revision + 1, now]);
    await tx.query(`
      INSERT INTO exam_answer_attachments (attempt_id, question_id, mime_type, content)
      VALUES ($1,$2,$3,decode($4,'base64')) ON CONFLICT (attempt_id, question_id)
      DO UPDATE SET mime_type = EXCLUDED.mime_type, content = EXCLUDED.content`,
    [attemptId, input.questionId, input.file.mimeType, bytes.toString("base64")]);
  } else {
    await tx.query("DELETE FROM exam_answer_attachments WHERE attempt_id = $1 AND question_id = $2", [attemptId, input.questionId]);
  }
  await tx.query("UPDATE exam_attempts SET answer_revision = $2 WHERE id = $1", [attemptId, revision + 1]);
  return { revision: revision + 1, savedAt: now.toISOString(), contact: await touchExamContact(tx, attempt, now) };
}
