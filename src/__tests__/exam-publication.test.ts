import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assignmentStatus, examPublicationSchema, paperSnapshot, type ExamPublication } from "@/lib/exams/publication";
import { examPublicationEnabled } from "@/lib/exams/publication-gate";
import { listPublishedAssignments, publishAssignment, type ExamTransaction } from "@/lib/exams/publication-store";
import { AssessmentSchema } from "@/lib/schemas";

const local = "http://localhost:3000/api/exams/assignments";
const localEnv = {
  NODE_ENV: "development",
  DB_PROVIDER: "postgres",
  DATABASE_URL: "postgresql://fixture@127.0.0.1/unitest_fixture",
  UNITEST_LOCAL_EXAM_PUBLICATION: "1",
} as NodeJS.ProcessEnv;

describe("exam publication contracts", () => {
  it("fails closed unless explicitly configured for isolated loopback development", () => {
    expect(examPublicationEnabled(local, { ...localEnv, UNITEST_LOCAL_EXAM_PUBLICATION: undefined })).toBe(false);
    expect(examPublicationEnabled(local, localEnv)).toBe(true);
    expect(examPublicationEnabled(local, { ...localEnv, NODE_ENV: "production" })).toBe(false);
    expect(examPublicationEnabled(local, { ...localEnv, VERCEL_ENV: "preview" })).toBe(false);
    expect(examPublicationEnabled(local, { ...localEnv, K_SERVICE: "fixture" })).toBe(false);
    expect(examPublicationEnabled(local, { ...localEnv, DATABASE_URL: "postgresql://fixture@database.invalid/db" })).toBe(false);
    expect(examPublicationEnabled("https://classroom.invalid", localEnv)).toBe(false);
  });

  it("rejects manipulated or invalid fields and defaults to one attempt", () => {
    const input = fixtureInput();
    expect(examPublicationSchema.parse(input).maxAttempts).toBe(1);
    expect(examPublicationSchema.safeParse({ ...input, teacherId: "teacher-one" }).success).toBe(false);
    expect(examPublicationSchema.safeParse({ ...input, classroomIds: ["room-one", "room-one"] }).success).toBe(false);
    expect(examPublicationSchema.safeParse({ ...input, closesAt: input.availableAt }).success).toBe(false);
    expect(examPublicationSchema.safeParse({ ...input, maxAttempts: 8 }).success).toBe(false);
  });

  it("returns private 404 responses for hosted assignment reads and mutations", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UNITEST_LOCAL_EXAM_PUBLICATION", "1");
    try {
      const { GET, POST } = await import("@/app/api/exams/assignments/route");
      const responses = await Promise.all([GET(new Request(local)), POST(new Request(local, { method: "POST" }))]);
      for (const response of responses) {
        expect(response.status).toBe(404);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

function fixturePaper(id = "paper-one", questionText = "Name the first element.") {
  return AssessmentSchema.parse({
    id, ownerUserId: "teacher-one", title: "Exam fixture", subject: "Science",
    academicLevel: "Introductory", mode: "educator", educatorApproved: true,
    createdAt: "2024-01-01T00:00:00.000Z", durationMinutes: 20, totalMarks: 2,
    questions: [{
      id: "question-one", type: "mcq", questionText,
      options: ["Helium", "Hydrogen", "Oxygen"], correctAnswer: "B",
      expectedAnswer: "Hydrogen", explanation: "Restricted fixture explanation.",
      difficulty: "easy", bloomLevel: "remember", topic: "Elements", concept: "Elements", maxMarks: 2,
    }],
  });
}

function fixtureInput(paper = fixturePaper(), classrooms = ["room-one"]) {
  const now = Date.now();
  return {
    paperId: paper.id, paperRevision: createHash("sha256").update(JSON.stringify(paperSnapshot(paper))).digest("hex"),
    publicationKey: randomUUID(), classroomIds: classrooms, title: "Exam fixture",
    availableAt: new Date(now + 3_600_000).toISOString(), closesAt: new Date(now + 7_200_000).toISOString(),
    durationMinutes: 20,
  };
}

type EmbeddedPostgres = ExamTransaction & {
  exec(sql: string): Promise<unknown>;
  transaction<T>(operation: (tx: ExamTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};
const embeddedModule = process.env.UNITEST_PGLITE_MODULE;

describe.skipIf(!embeddedModule)("exam publication with embedded PostgreSQL", () => {
  let db: EmbeddedPostgres;
  const verified = "teacher-one";
  const parse = (input: ReturnType<typeof fixtureInput>) => examPublicationSchema.parse(input);
  const publish = (input: ExamPublication, teacher = verified) => db.transaction(tx => publishAssignment(tx, teacher, input));
  const insertPaper = async (paper: ReturnType<typeof fixturePaper>) => {
    await db.query(
      `INSERT INTO question_papers (id, owner_user_id, subject, educator_approved, data)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [paper.id, paper.ownerUserId, paper.subject, paper.educatorApproved, JSON.stringify(paper)],
    );
  };

  beforeEach(async () => {
    // A local tool dependency is optional and never connects to a database URL.
    const { PGlite } = createRequire(import.meta.url)(embeddedModule!) as { PGlite: new () => EmbeddedPostgres };
    db = new PGlite();
    await db.exec(readFileSync("db/migrations/001_initial_schema.sql", "utf8"));
    await expect(db.transaction(tx => listPublishedAssignments(tx, verified))).rejects.toMatchObject({ status: 503 });
    await db.transaction(async tx => {
      // The embedded engine's transaction object also implements exec for migration files.
      await (tx as EmbeddedPostgres).exec(readFileSync("db/migrations/002_classroom_exams.sql", "utf8"));
    });
    await db.exec(`
      CREATE ROLE exam_test_runtime;
      INSERT INTO users (uid,email,role,email_verified,data) VALUES
        ('teacher-one','one@example.test','teacher',true,'{}'),
        ('teacher-two','two@example.test','teacher',true,'{}'),
        ('unverified','three@example.test','teacher',false,'{}'),
        ('student-one','four@example.test','student',true,'{}');
      INSERT INTO classrooms (id,teacher_id,enrollment_code,subject,data) VALUES
        ('room-one','teacher-one','FIXTURE1','Science','{}'),
        ('room-two','teacher-one','FIXTURE2','Science','{}'),
        ('room-other','teacher-two','FIXTURE3','Science','{}');
    `);
    await insertPaper(fixturePaper());
    await db.exec(readFileSync("db/grant-exam-publication.sql", "utf8").replaceAll(':"runtime_role"', "exam_test_runtime"));
    // Existing baseline access needed by the publication's row locks.
    await db.exec("GRANT SELECT, UPDATE ON users, classrooms, question_papers TO exam_test_runtime; GRANT SELECT ON schema_migrations TO exam_test_runtime");
  }, 90_000);

  afterEach(async () => { await db?.close(); });

  it("rejects unverified users, foreign classroom or paper IDs, stale revisions and unapproved papers", async () => {
    const input = parse(fixtureInput());
    await expect(publish(input, "unverified")).rejects.toMatchObject({ status: 403 });
    await expect(publish(input, "student-one")).rejects.toMatchObject({ status: 403 });
    await expect(publish({ ...input, classroomIds: ["room-other"] })).rejects.toMatchObject({ status: 404 });
    await expect(publish({ ...input, classroomIds: ["room-other"] }, "teacher-two")).rejects.toMatchObject({ status: 404 });
    await expect(publish({ ...input, paperRevision: "1".repeat(64) })).rejects.toMatchObject({ status: 409 });

    const draft = { ...fixturePaper("paper-draft"), educatorApproved: false };
    await insertPaper(draft);
    await expect(publish(parse(fixtureInput(draft)))).rejects.toMatchObject({ status: 409 });
    expect(await db.transaction(tx => listPublishedAssignments(tx, verified))).toEqual([]);
  });

  it("publishes once under the restricted role and retains privately stored questions after an edit", async () => {
    const input = parse(fixtureInput(fixturePaper(), ["room-two", "room-one"]));
    const first = await db.transaction(async tx => {
      await tx.query("SET LOCAL ROLE exam_test_runtime");
      return publishAssignment(tx, verified, input);
    });
    const replay = await publish({ ...input, classroomIds: ["room-one", "room-two"] });
    expect(replay).toEqual({ assignment: first.assignment, replayed: true });
    await expect(publish({ ...input, title: "Different" })).rejects.toMatchObject({ status: 409 });
    expect(first.assignment).toMatchObject({ classroomIds: ["room-one", "room-two"], questionCount: 1, maxAttempts: 1 });
    expect(JSON.stringify(first)).not.toContain("Hydrogen");
    expect(assignmentStatus(first.assignment, Date.parse(input.closesAt))).toBe("closed");
    expect(await db.transaction(tx => listPublishedAssignments(tx, "teacher-two"))).toEqual([]);

    await db.query("UPDATE question_papers SET data = jsonb_set(data, '{questions,0,questionText}', to_jsonb('Edited prompt'::text)) WHERE id = 'paper-one'");
    const result = await db.query<{ content: ReturnType<typeof paperSnapshot> }>("SELECT content FROM exam_paper_snapshots");
    expect(result.rows[0]?.content).toEqual(paperSnapshot(fixturePaper()));
    await expect(db.query("UPDATE exam_paper_snapshots SET content = '{}'")).rejects.toMatchObject({ code: "55000" });

    await expect(db.transaction(async tx => {
      await tx.query("SET LOCAL ROLE exam_test_runtime");
      await tx.query("SELECT * FROM exam_results");
    })).rejects.toMatchObject({ code: "42501" });
    await expect(db.transaction(async tx => {
      await tx.query("SET LOCAL ROLE exam_test_runtime");
      await tx.query("DELETE FROM exam_paper_snapshots");
    })).rejects.toMatchObject({ code: "42501" });
    await expect(db.query("UPDATE classroom_assignments SET closes_at = closes_at + interval '1 hour'")).rejects.toMatchObject({ code: "55000" });
  });

  it("groups copies, blocks overlapping sealed papers and allows a distinct replacement", async () => {
    await publish(parse(fixtureInput()));
    const copy = fixturePaper("paper-copy", "  NAME the first element! ");
    await insertPaper(copy);
    const input = parse(fixtureInput(copy, ["room-two"]));
    await publish(input);
    const count = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM exam_disclosure_groups");
    expect(count.rows[0]?.count).toBe(1);

    await db.query("UPDATE exam_disclosure_groups SET sealed_at = clock_timestamp(), first_disclosed_at = clock_timestamp()");
    await expect(db.query("UPDATE exam_disclosure_groups SET sealed_at = NULL")).rejects.toMatchObject({ code: "55000" });
    await expect(publish({ ...input, publicationKey: randomUUID() })).rejects.toMatchObject({ status: 409 });

    const originalWithEdits = fixturePaper("paper-one", "Edited prompt");
    await db.query("UPDATE question_papers SET data = $1::jsonb WHERE id = 'paper-one'", [JSON.stringify(originalWithEdits)]);
    await expect(publish(parse(fixtureInput(originalWithEdits)))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("sealed exam") });
    const replacement = fixturePaper("paper-replacement", "Describe a covalent bond.");
    await insertPaper(replacement);
    expect((await publish(parse(fixtureInput(replacement)))).replayed).toBe(false);
  });
});
