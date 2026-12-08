import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { AssessmentSchema } from "@/lib/schemas";
import { paperSnapshot, type ExamPublication, type PublishedAssignment } from "./publication";

type Rows<Row> = { rows: Row[] };
export type ExamTransaction = {
  query<Row extends Record<string, unknown>>(sql: string, values?: unknown[]): Promise<Rows<Row>>;
};

export class ExamPublicationError extends Error {
  constructor(message: string, public readonly status: 404 | 409 | 400 | 403 | 503) {
    super(message);
  }
}

export const EXAM_SCHEMA_VERSION = "002_classroom_exams";
const TWO_DAYS_MS = 48 * 60 * 60 * 1000;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const normalize = (value: string) => value.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

type AssignmentRow = Omit<PublishedAssignment, "maxMarks" | "availableAt" | "closesAt" | "publishedAt"> & {
  maxMarks: string;
  availableAt: Date | string;
  closesAt: Date | string;
  publishedAt: Date | string;
  publicationHash: string;
};
const assignmentSelect = `
  SELECT a.id, a.title, a.description, a.instructions, a.state,
         a.available_at AS "availableAt", a.closes_at AS "closesAt", a.published_at AS "publishedAt",
         a.duration_seconds / 60 AS "durationMinutes", a.max_attempts AS "maxAttempts",
         a.publication_hash AS "publicationHash", s.question_count AS "questionCount", s.max_marks AS "maxMarks",
         ARRAY(SELECT t.classroom_id FROM classroom_assignment_targets t
           WHERE t.assignment_id = a.id ORDER BY t.classroom_id) AS "classroomIds"
    FROM classroom_assignments a JOIN exam_paper_snapshots s ON s.id = a.snapshot_id
`;

function metadata(row: AssignmentRow): PublishedAssignment {
  return {
    id: row.id, title: row.title, description: row.description, instructions: row.instructions,
    state: row.state, classroomIds: row.classroomIds, durationMinutes: row.durationMinutes,
    maxAttempts: row.maxAttempts, questionCount: row.questionCount, maxMarks: Number(row.maxMarks),
    availableAt: new Date(row.availableAt).toISOString(), closesAt: new Date(row.closesAt).toISOString(),
    publishedAt: new Date(row.publishedAt).toISOString(),
  };
}

export async function requireExamPublicationSchema(tx: ExamTransaction) {
  const result = await tx.query<{ ready: boolean }>(
    "SELECT EXISTS (SELECT FROM schema_migrations WHERE version = $1) AS ready",
    [EXAM_SCHEMA_VERSION],
  );
  if (!result.rows[0]?.ready) throw new ExamPublicationError("Classroom examination schema is unavailable.", 503);
}

async function requireVerifiedTeacherRow(tx: ExamTransaction, teacherId: string, lock = false) {
  const result = await tx.query<{ uid: string }>(
    `SELECT uid FROM users WHERE uid = $1 AND role = 'teacher' AND email_verified${lock ? " FOR SHARE" : ""}`,
    [teacherId],
  );
  if (!result.rows.length) throw new ExamPublicationError("A verified teacher account is required.", 403);
}

export async function listPublishedAssignments(tx: ExamTransaction, teacherId: string) {
  await requireExamPublicationSchema(tx);
  await requireVerifiedTeacherRow(tx, teacherId);
  const { rows } = await tx.query<AssignmentRow>(
    `${assignmentSelect} WHERE a.teacher_id = $1 ORDER BY a.published_at DESC, a.id DESC LIMIT 50`, [teacherId],
  );
  return rows.map(metadata);
}

export async function publishAssignment(tx: ExamTransaction, teacherId: string, input: ExamPublication) {
  await requireExamPublicationSchema(tx);
  await requireVerifiedTeacherRow(tx, teacherId, true);
  // Serializes a teacher's concurrent publication and content-group creation.
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`unitest-exam-publication:${teacherId}`]);

  const classroomIds = [...input.classroomIds].sort();
  const publicationHash = hash({ ...input, classroomIds });
  const findPublication = () => tx.query<AssignmentRow>(
    `${assignmentSelect} WHERE a.teacher_id = $1 AND a.publication_key = $2`, [teacherId, input.publicationKey],
  );

  const prior = (await findPublication()).rows[0];
  if (prior) {
    if (prior.publicationHash !== publicationHash) throw new ExamPublicationError("The publication key was already used.", 409);
    return { assignment: metadata(prior), replayed: true };
  }

  const { rows: classrooms } = await tx.query<{ id: string }>(
    "SELECT id FROM classrooms WHERE teacher_id = $1 AND id = ANY($2::text[]) ORDER BY id FOR SHARE",
    [teacherId, classroomIds],
  );
  if (classrooms.length !== classroomIds.length) throw new ExamPublicationError("Classroom not found.", 404);

  const { rows: papers } = await tx.query<{ data: unknown; educator_approved: boolean }>(
    "SELECT data, educator_approved FROM question_papers WHERE id = $1 AND owner_user_id = $2 FOR SHARE",
    [input.paperId, teacherId],
  );
  const stored = papers[0];
  if (!stored) throw new ExamPublicationError("Question paper not found.", 404);
  const parsed = AssessmentSchema.safeParse(stored.data);
  if (!stored.educator_approved || !parsed.success || parsed.data.mode !== "educator" ||
      !parsed.data.educatorApproved || parsed.data.lifecycleStatus !== "ready" || parsed.data.isPreview ||
      parsed.data.id !== input.paperId || parsed.data.ownerUserId !== teacherId) {
    throw new ExamPublicationError("Approve and save this question paper before publishing.", 409);
  }
  const snapshot = paperSnapshot(parsed.data);
  const revision = hash(snapshot);
  if (revision !== input.paperRevision) throw new ExamPublicationError("The saved paper differs from the editor. Reload before publishing.", 409);
  const questionIds = snapshot.questions.map(question => question.id);
  const questionHashes = snapshot.questions.map(question => normalize(question.questionText)).map(hash).sort();
  if (new Set(questionIds).size !== questionIds.length) throw new ExamPublicationError("The paper contains repeated question IDs.", 409);
  const identityEntries = [
    { kind: "lineage", identity: input.paperId },
    { kind: "content", identity: hash(questionHashes) },
    ...[...new Set(questionHashes)].map(identity => ({ kind: "question", identity })),
  ];
  const identities = JSON.stringify(identityEntries);

  const { rows: groups } = await tx.query<{ id: string; sealed_at: Date | null; authorization_cap_at: Date | string }>(
    `SELECT g.id, g.sealed_at, g.authorization_cap_at FROM exam_disclosure_groups g
      WHERE g.teacher_id = $1 AND EXISTS (
        SELECT FROM exam_paper_identities i
        JOIN jsonb_to_recordset($2::jsonb) AS candidate(kind text, identity text)
          ON (i.kind, i.identity) = (candidate.kind, candidate.identity)
        WHERE i.group_id = g.id
      ) ORDER BY g.id FOR UPDATE`, [teacherId, identities],
  );
  const group = groups[0];
  if (groups.length > 1 || group?.sealed_at) {
    throw new ExamPublicationError("This paper overlaps a sealed exam or multiple exam groups. Use a new paper with distinct questions.", 409);
  }

  const { rows: [clock] } = await tx.query<{ now: Date | string }>("SELECT clock_timestamp() AS now");
  if (!clock) throw new ExamPublicationError("The database clock is unavailable.", 503);
  const now = new Date(clock.now);
  const closesAt = Date.parse(input.closesAt);
  if (closesAt - Math.max(now.getTime(), Date.parse(input.availableAt)) < input.durationMinutes * 60_000) {
    throw new ExamPublicationError("There must be enough time remaining for the full examination.", 400);
  }
  const cap = group ? new Date(group.authorization_cap_at).getTime() : closesAt + TWO_DAYS_MS;
  if (closesAt > cap || now.getTime() >= cap) {
    throw new ExamPublicationError("The proposed window exceeds this paper group's authorization cutoff.", 409);
  }

  const groupId = group?.id ?? randomUUID();
  if (!group) {
    await tx.query("INSERT INTO exam_disclosure_groups (id, teacher_id, created_at, authorization_cap_at) VALUES ($1, $2, $3, $4)",
      [groupId, teacherId, now, new Date(cap)]);
  }
  await tx.query(
    `INSERT INTO exam_paper_identities (teacher_id, kind, identity, group_id)
     SELECT $1, candidate.kind, candidate.identity, $2 FROM jsonb_to_recordset($3::jsonb) AS candidate(kind text, identity text)
     ON CONFLICT (teacher_id, kind, identity) DO NOTHING`, [teacherId, groupId, identities],
  );

  const snapshotId = randomUUID();
  const { rows: snapshots } = await tx.query<{ id: string }>(
    `INSERT INTO exam_paper_snapshots
       (id, group_id, teacher_id, source_paper_id, source_revision, schema_version, content, question_count, max_marks)
     VALUES ($1, $2, $3, $4, $5, 1, $6::jsonb, $7, $8)
     ON CONFLICT (teacher_id, source_paper_id, source_revision) DO NOTHING RETURNING id`,
    [snapshotId, groupId, teacherId, input.paperId, revision, JSON.stringify(snapshot), snapshot.questions.length, snapshot.totalMarks],
  );
  const existingSnapshot = snapshots.length ? snapshots[0] : (await tx.query<{ id: string }>(
    "SELECT id FROM exam_paper_snapshots WHERE teacher_id = $1 AND source_paper_id = $2 AND source_revision = $3 AND group_id = $4",
    [teacherId, input.paperId, revision, groupId],
  )).rows[0];
  if (!existingSnapshot) throw new ExamPublicationError("The paper's published revision could not be resolved.", 409);
  const assignmentId = randomUUID();
  await tx.query(
    `INSERT INTO classroom_assignments
       (id, snapshot_id, teacher_id, publication_key, publication_hash, title, description, instructions,
        available_at, closes_at, duration_seconds, max_attempts, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [assignmentId, existingSnapshot.id, teacherId, input.publicationKey, publicationHash, input.title, input.description,
      input.instructions, input.availableAt, input.closesAt, input.durationMinutes * 60, input.maxAttempts, now],
  );
  await tx.query(
    `INSERT INTO classroom_assignment_targets (assignment_id, classroom_id, teacher_id)
     SELECT $1, target, $2 FROM unnest($3::text[]) AS target`, [assignmentId, teacherId, classroomIds],
  );
  const { rows: [published] } = await findPublication();
  if (!published) throw new ExamPublicationError("The published assignment could not be read.", 503);
  return { assignment: metadata(published), replayed: false };
}
