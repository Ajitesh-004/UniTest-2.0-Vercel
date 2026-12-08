import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssessmentSchema } from "@/lib/schemas";
import { examPublicationSchema, paperSnapshot } from "@/lib/exams/publication";
import { publishAssignment, type ExamTransaction } from "@/lib/exams/publication-store";
import { attemptStartSchema, consentActionSchema, type AttemptStart } from "@/lib/exams/student-contracts";
import { submitExamSchema } from "@/lib/exams/completion-contracts";
import { reconcileDueExams } from "@/lib/exams/finalizer";
import { claimExamGrading, finishExamGrading, gradeExam, loadExamGradingInput } from "@/lib/exams/grading-worker";
import { listExamReceipts, projectReleasedExams, readExamResult } from "@/lib/exams/result-store";
import { changeTeacherRetake, listTeacherRetakes } from "@/lib/exams/retake-store";
import { teacherAssignments, teacherExamOverview, teacherSubmissions } from "@/lib/exams/teacher-dashboard-store";
import { reviewTeacherIncident, teacherExamAttachment, teacherExamAttempt, teacherIncidentExport } from "@/lib/exams/teacher-attempt-store";
import { changeTeacherAssignment } from "@/lib/exams/teacher-lifecycle-store";
import { sharedPracticeHistory } from "@/lib/classrooms/practice-history";
import { SYNTHETIC_PNG } from "./upload-fixtures";
import {
  changeExamAttachment, changeExamConsent, claimExamWriter, discoverAssignments, getExamAttempt, heartbeatExam,
  recoverExam, reportExamIncident, saveExamAnswer, startExamAttempt, submitExamAttempt,
} from "@/lib/exams/student-store";

const gemini = vi.hoisted(() => vi.fn());
vi.mock("@/lib/gemini/client", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/gemini/client")>(), generateStructuredWithRetry: gemini,
}));

const embeddedModule = process.env.UNITEST_PGLITE_MODULE;
const roomOne = "fixture-room-one";
const roomTwo = "fixture-room-two";
const student = "fixture-student";
const teacher = "fixture-teacher";
const enrollmentId = "original-enrollment";
const currentSharing = "original-sharing";

describe("student examination boundaries", () => {
  it("requires versioned affirmative rules and sharing acknowledgements and rejects extra client claims", () => {
    const grant = { action: "grant", classroomId: roomOne, consentVersion: 1, rulesVersion: 1,
      expectedConsentId: null, acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true };
    expect(consentActionSchema.safeParse(grant).success).toBe(true);
    expect(consentActionSchema.safeParse({ ...grant, acknowledgeMonitoringAndDelay: false }).success).toBe(false);
    expect(consentActionSchema.safeParse({ ...grant, rulesVersion: 2 }).success).toBe(false);
    expect(attemptStartSchema.safeParse({ ...startInput(randomUUID()), studentId: student, deadlineAt: "later" }).success).toBe(false);
  });

  it("returns private 404s from all student exam routes on hosted builds", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UNITEST_LOCAL_EXAM_PUBLICATION", "1");
    try {
      const list = await import("@/app/api/exams/student/assignments/route");
      const detail = await import("@/app/api/exams/student/assignments/[id]/route");
      const consent = await import("@/app/api/exams/student/assignments/[id]/consent/route");
      const start = await import("@/app/api/exams/student/assignments/[id]/start/route");
      const attempt = await import("@/app/api/exams/student/attempts/[id]/route");
      const incidents = await import("@/app/api/exams/student/attempts/[id]/incidents/route");
      const context = { params: Promise.resolve({ id: randomUUID() }) };
      const request = (method = "GET") => new Request("http://localhost:3000/api/exams/student/assignments", { method });
      const responses = await Promise.all([
        list.GET(request()), detail.GET(request(), context), consent.POST(request("POST"), context),
        start.POST(request("POST"), context), attempt.GET(request(), context),
        attempt.PATCH(request("PATCH"), context),
        incidents.POST(request("POST"), context),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(404);
        expect(response.headers.get("cache-control")).toContain("private, no-store");
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("bypasses the service worker for exam pages and payloads", () => {
    const events: Record<string, (event: unknown) => void> = {};
    const respondWith = vi.fn();
    runInNewContext(readFileSync("public/sw.js", "utf8"), {
      URL, self: { location: { origin: "https://fixture.invalid" }, addEventListener: (name: string, callback: typeof events[string]) => {
        events[name] = callback;
      } },
    });
    for (const url of ["/assigned-exams?assignment=fixture", "/api/exams/student/assignments", "/api/exams/student/attempts/fixture"]) {
      events.fetch?.({ request: new Request(`https://fixture.invalid${url}`), respondWith });
    }
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("rejects trusted termination reasons in student submission and keeps workers gated", async () => {
    expect(submitExamSchema.safeParse({ writerKey: randomUUID(), leaseEpoch: 1, reason: "integrity" }).success).toBe(false);
    const { POST } = await import("@/app/api/exams/internal/[action]/route");
    const params = { params: Promise.resolve({ action: "grade" }) };
    const request = new Request("http://localhost/api/exams/internal/grade", { method: "POST" });
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UNITEST_LOCAL_EXAM_PUBLICATION", "1");
    try {
      expect((await POST(request, params)).status).toBe(404);
      vi.stubEnv("NODE_ENV", "test");
      vi.stubEnv("VERCEL", "");
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("K_SERVICE", "");
      vi.stubEnv("DB_PROVIDER", "postgres");
      vi.stubEnv("DATABASE_URL", "postgresql://fixture@127.0.0.1/unitest_fixture");
      vi.stubEnv("UNITEST_LOCAL_EXAM_WORKER_SECRET", "synthetic-worker-token-for-fixtures-only");
      const unauthorized = await POST(request, params);
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.headers.get("cache-control")).toContain("no-store");
    } finally { vi.unstubAllEnvs(); }
  });

  it("grades objective and mixed work without planning calls, and rejects malformed rubric batches", async () => {
    gemini.mockReset();
    const snapshot = paperSnapshot(fixturePaper());
    const option = { question_id: "fixture-mcq", value: { kind: "option", optionId: "option-2" } };
    const objective = await gradeExam({ snapshot, answers: [option] });
    expect(objective).toMatchObject({ awardedMarks: 2, totalMarks: 4, method: "objective",
      questions: [{ evaluation: { correctness: "correct" } }, { evaluation: { correctness: "unanswered" } }] });
    expect(gemini).not.toHaveBeenCalled();
    const answers = [option, { question_id: "fixture-text", value: { kind: "text", text: "Synthetic response" } }];
    const rubric = { questionId: "fixture-text", marksAwarded: 1, correctness: "partial",
      explanation: "Some credit.", recommendedRevision: "Practice this topic.", constructiveFeedback: "Add more reasoning." };
    gemini.mockResolvedValueOnce({ data: { evaluations: [rubric] } });
    expect(await gradeExam({ snapshot, answers })).toMatchObject({ awardedMarks: 3, method: "rubric" });
    for (const evaluations of [[], [rubric, rubric], [{ ...rubric, marksAwarded: 3 }]]) {
      gemini.mockResolvedValueOnce({ data: { evaluations } });
      await expect(gradeExam({ snapshot, answers })).rejects.toThrow();
    }
  });
});

function startInput(consentId: string, classroomId = roomOne): AttemptStart {
  return { classroomId, consentId, startKey: randomUUID(), writerKey: randomUUID() };
}

function enrollment(classroomId: string, id: string, consentId?: string, studentId = student) {
  const now = new Date().toISOString();
  return { id, classroomId, studentId, teacherId: teacher, classroomName: classroomId, teacherName: "Fixture Teacher",
    subject: "Science", studentName: "Fixture Student", studentEmail: "student@example.test",
    shareAssessments: true, joinedAt: now,
    consent: consentId ? { id: consentId, granted: true, policyVersion: 1, recordedAt: now } : undefined };
}

function fixturePaper() {
  const base = { expectedAnswer: "Hidden expected fixture", explanation: "Hidden explanation fixture",
    difficulty: "easy", bloomLevel: "remember", topic: "Elements", concept: "Elements",
    rubric: [{ criterion: "Hidden rubric fixture", maxPoints: 2, description: "Fixture rubric explanation" }], maxMarks: 2 };
  return AssessmentSchema.parse({
    id: "fixture-paper", ownerUserId: teacher, title: "Synthetic Midterm", subject: "Science", academicLevel: "Introductory",
    mode: "educator", educatorApproved: true, createdAt: new Date().toISOString(), durationMinutes: 20, totalMarks: 4,
    questions: [
      { ...base, id: "fixture-mcq", type: "mcq", questionText: "Select a noble gas.", options: ["Oxygen", "Helium", "Hydrogen"], correctAnswer: "B" },
      { ...base, id: "fixture-text", type: "short_answer", questionText: "Explain your reasoning.", correctAnswer: "Hidden written key" },
    ],
  });
}

type EmbeddedPostgres = ExamTransaction & {
  exec(sql: string): Promise<unknown>;
  transaction<T>(operation: (tx: ExamTransaction & { exec(sql: string): Promise<unknown> }) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

describe.skipIf(!embeddedModule)("student attempts with embedded PostgreSQL", () => {
  let db: EmbeddedPostgres;
  let assignment: string;
  let available: number;
  let closes: number;
  const at = <T,>(now: number, operation: (tx: ExamTransaction) => Promise<T>, completion = false) => db.transaction(async tx => {
    await tx.query(completion ? "SET LOCAL ROLE exam_completion_runtime" : "SET LOCAL ROLE exam_student_runtime");
    await tx.query("SET LOCAL search_path = fixture_clock, pg_catalog, public");
    await tx.query("SELECT set_config('unitest.fixture_time', $1, true)", [new Date(now).toISOString()]);
    return operation(tx);
  });
  const complete = <T,>(now: number, operation: (tx: ExamTransaction) => Promise<T>) => at(now, operation, true);
  const grant = (options: { room?: string; expectedConsentId?: string | null; studentId?: string } = {}) =>
    at(available, tx => changeExamConsent(tx, options.studentId ?? student, assignment, {
      action: "grant", classroomId: options.room ?? roomOne, expectedConsentId: options.expectedConsentId ?? null,
      consentVersion: 1, rulesVersion: 1, acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true,
    }));
  const start = (request: AttemptStart, atTime = available, studentId = student) =>
    at(atTime, tx => startExamAttempt(tx, studentId, assignment, request));

  async function writeEnrollment(room: string, id: string, sharing?: string, uid = student) {
    await db.query(
      `INSERT INTO enrollments (classroom_id, student_id, share_assessments, data) VALUES ($1, $2, true, $3::jsonb)
       ON CONFLICT (classroom_id, student_id) DO UPDATE SET data = EXCLUDED.data`,
      [room, uid, JSON.stringify(enrollment(room, id, sharing, uid))],
    );
  }

  async function enableIntegrity() {
    await db.transaction(tx => tx.exec(readFileSync("db/migrations/005_exam_integrity.sql", "utf8")));
    await db.exec(readFileSync("db/grant-exam-integrity.sql", "utf8").replaceAll(':"runtime_role"', "exam_completion_runtime"));
  }

  async function enableRecovery() {
    await enableIntegrity();
    await db.transaction(tx => tx.exec(readFileSync("db/migrations/006_exam_recovery_retakes.sql", "utf8")));
    await db.exec(readFileSync("db/grant-exam-recovery-retakes.sql", "utf8").replaceAll(':"runtime_role"', "exam_completion_runtime"));
  }

  async function enableOversight() {
    await enableRecovery();
    await db.transaction(tx => tx.exec(readFileSync("db/migrations/007_teacher_exam_oversight.sql", "utf8")));
    await db.exec(readFileSync("db/grant-teacher-exam-oversight.sql", "utf8").replaceAll(':"runtime_role"', "exam_completion_runtime"));
  }

  beforeEach(async () => {
    const { PGlite } = createRequire(import.meta.url)(embeddedModule!) as { PGlite: new () => EmbeddedPostgres };
    db = new PGlite();
    for (const name of ["001_initial_schema", "002_classroom_exams", "003_exam_attempt_foundations", "004_exam_finalization"]) {
      await db.transaction(tx => tx.exec(readFileSync(`db/migrations/${name}.sql`, "utf8")));
    }
    await db.exec(`
      CREATE ROLE exam_student_runtime;
      CREATE ROLE exam_completion_runtime;
      GRANT exam_student_runtime TO exam_completion_runtime;
      CREATE SCHEMA fixture_clock;
      CREATE FUNCTION fixture_clock.clock_timestamp() RETURNS timestamptz LANGUAGE sql STABLE AS
      'SELECT current_setting(''unitest.fixture_time'')::timestamptz';
      GRANT USAGE ON SCHEMA fixture_clock TO exam_student_runtime;
      INSERT INTO users (uid,email,role,email_verified,data) VALUES
        ('fixture-teacher','teacher@example.test','teacher',true,'{"fullName":"Fixture Teacher"}'),
        ('fixture-student','student@example.test','student',true,'{}'),
        ('fixture-other','other@example.test','student',true,'{}'),
        ('fixture-unverified','unverified@example.test','student',false,'{}');
      INSERT INTO classrooms (id,teacher_id,enrollment_code,subject,data) VALUES
        ('fixture-room-one','fixture-teacher','SYNTH001','Science','{"name":"Room One"}'),
        ('fixture-room-two','fixture-teacher','SYNTH002','Science','{"name":"Room Two"}'),
        ('fixture-room-other','fixture-teacher','SYNTH003','Science','{"name":"Other Room"}');
      GRANT SELECT, UPDATE ON users, classrooms, enrollments, question_papers TO exam_student_runtime;
      GRANT SELECT ON schema_migrations, assessment_results TO exam_student_runtime;
    `);
    for (const file of ["grant-exam-publication", "grant-exam-attempts"]) {
      await db.exec(readFileSync(`db/${file}.sql`, "utf8").replaceAll(':"runtime_role"', "exam_student_runtime"));
    }
    await db.exec(readFileSync("db/grant-exam-finalization.sql", "utf8").replaceAll(':"runtime_role"', "exam_completion_runtime"));
    await writeEnrollment(roomOne, enrollmentId, currentSharing);
    await writeEnrollment(roomTwo, "second-enrollment", "second-sharing");
    await writeEnrollment("fixture-room-other", "outside-enrollment", "outside-sharing", "fixture-other");
    const paper = fixturePaper();
    await db.query("INSERT INTO question_papers (id, owner_user_id, subject, educator_approved, data) VALUES($1,$2,$3,true,$4::jsonb)",
      [paper.id, teacher, paper.subject, JSON.stringify(paper)]);
    available = Date.now() + 120_000;
    closes = available + 3_600_000;
    const result = await db.transaction(tx => publishAssignment(tx, teacher, examPublicationSchema.parse({
      paperId: paper.id,
      paperRevision: createHash("sha256").update(JSON.stringify(paperSnapshot(paper))).digest("hex"),
      publicationKey: randomUUID(), classroomIds: [roomOne, roomTwo], title: "Synthetic Midterm",
      instructions: "Read the directions carefully.", availableAt: new Date(available).toISOString(),
      closesAt: new Date(closes).toISOString(), durationMinutes: 20,
    })));
    assignment = result.assignment.id;
  }, 90_000);
  afterEach(async () => { await db?.close(); });

  it("discovers only eligible targets, shows status and denies unverified, foreign and missing assignments", async () => {
    const list = await at(available - 1, tx => discoverAssignments(tx, student));
    expect(list).toMatchObject([{ id: assignment, teacherName: "Fixture Teacher", status: "upcoming",
      classrooms: [{ id: roomOne }, { id: roomTwo }], remainingAttempts: 1 }]);
    expect(JSON.stringify(list)).not.toMatch(/Helium|rubric|correctAnswer|Hidden expected/);
    expect(await at(available, tx => discoverAssignments(tx, "fixture-other"))).toEqual([]);
    await expect(at(available, tx => discoverAssignments(tx, "fixture-unverified"))).rejects.toMatchObject({ status: 403 });
    await expect(at(available, tx => discoverAssignments(tx, "fixture-other", assignment))).rejects.toMatchObject({ status: 404 });
    await expect(at(available, tx => discoverAssignments(tx, student, randomUUID()))).rejects.toMatchObject({ status: 404 });
  });

  it("requires current classroom consent and preserves history when choosing a different class before start", async () => {
    await writeEnrollment(roomOne, enrollmentId); // Legacy boolean is true and still grants no consent.
    await expect(grant()).rejects.toMatchObject({ code: "CLASSROOM_CONSENT_REQUIRED" });
    await expect(grant({ room: "fixture-room-other" })).rejects.toMatchObject({ status: 404 });
    const first = await grant({ room: roomTwo });
    if (!first.consentId) throw new Error("Fixture consent missing");
    await at(available, tx => changeExamConsent(tx, student, assignment,
      { action: "withdraw", classroomId: roomTwo, expectedConsentId: first.consentId }));
    await writeEnrollment(roomOne, enrollmentId, currentSharing);
    const second = await grant();
    expect(second.consentId).not.toBe(first.consentId);
    const values = await db.query("SELECT classroom_id, withdrawn_at FROM exam_participation_consents ORDER BY classroom_id");
    expect(values.rows).toMatchObject([{ classroom_id: roomOne, withdrawn_at: null }, { classroom_id: roomTwo, withdrawn_at: expect.anything() }]);
  });

  it("validates the exact availability and closure boundaries against the database clock", async () => {
    const { consentId } = await grant();
    const input = startInput(consentId!);
    await expect(start(input, available - 1)).rejects.toMatchObject({ code: "EXAM_WINDOW_CLOSED" });
    await expect(start(input, closes)).rejects.toMatchObject({ code: "EXAM_WINDOW_CLOSED" });
    const { attempt } = await start(input, closes - 60_000);
    expect(attempt.startedAt).toBe(new Date(closes - 60_000).toISOString());
    expect(attempt.deadlineAt).toBe(new Date(closes).toISOString());
    expect(attempt.serverNow).toBe(attempt.startedAt);
    const timedOut = await at(closes, tx => getExamAttempt(tx, student, attempt.id));
    expect(timedOut).toMatchObject({ state: "expired", questions: [], answers: [] });
    await expect(at(closes, tx => saveExamAnswer(tx, student, attempt.id, {
      writerKey: input.writerKey, leaseEpoch: 1, expectedRevision: 0, questionId: "fixture-mcq", answer: { kind: "blank" },
    }))).rejects.toMatchObject({ code: "EXAM_ATTEMPT_CLOSED" });
  });

  it("serializes starts, recovers a lost response, and returns ordered safe immutable questions", async () => {
    const { consentId } = await grant();
    const input = startInput(consentId!);
    await db.query("UPDATE question_papers SET data = jsonb_set(data, '{questions,0,questionText}', to_jsonb('Edited draft'::text))");
    const concurrent = await Promise.all([start(input), start(input, available + 7_000)]);
    const first = concurrent.find(result => !result.replayed);
    const retry = concurrent.find(result => result.replayed);
    expect(first?.attempt.id).toBe(retry?.attempt.id);
    expect(first?.attempt.deadlineAt).toBe(retry?.attempt.deadlineAt);
    expect(first?.attempt.questions[0]).toMatchObject({ id: "fixture-mcq", text: "Select a noble gas.",
      options: [{ id: "option-1", text: "Oxygen" }, { id: "option-2", text: "Helium" }, { id: "option-3", text: "Hydrogen" }] });
    expect(JSON.stringify(first)).not.toMatch(/rubric|correctAnswer|expectedAnswer|writer_token_hash|Hidden|vault/i);
    expect((await db.query("SELECT count(*)::int AS count FROM exam_attempts")).rows).toEqual([{ count: 1 }]);
    await expect(start(startInput(consentId!))).rejects.toMatchObject({ code: "EXAM_ATTEMPTS_EXHAUSTED" });
    await expect(at(available + 10_000, tx => getExamAttempt(tx, "fixture-other", first!.attempt.id))).rejects.toMatchObject({ status: 404 });
  });

  it("keeps an active attempt private after withdrawal and denies historical access after rejoining", async () => {
    const { consentId } = await grant();
    const input = startInput(consentId!);
    const { attempt } = await start(input);
    await at(available + 1000, tx => changeExamConsent(tx, student, assignment,
      { action: "withdraw", classroomId: roomOne, expectedConsentId: consentId! }));
    expect((await at(available + 2000, tx => getExamAttempt(tx, student, attempt.id))).state).toBe("in_progress");
    const { consentId: regrantId } = await grant();
    expect(regrantId).not.toBe(consentId);
    await writeEnrollment(roomOne, "new-enrollment", "new-sharing");
    await expect(at(available + 2000, tx => getExamAttempt(tx, student, attempt.id))).rejects.toMatchObject({ status: 404 });
    await expect(start(startInput(regrantId!))).rejects.toMatchObject({ code: "EXAM_CONSENT_REQUIRED" });
    const newer = await grant({ expectedConsentId: regrantId });
    await expect(start(startInput(newer.consentId!))).rejects.toMatchObject({ code: "EXAM_ATTEMPTS_EXHAUSTED" });
    await expect(start(input)).rejects.toMatchObject({ status: 404 });
    const results = await db.query("SELECT consent_id FROM exam_attempts");
    expect(results.rows).toEqual([{ consent_id: consentId }]);
  });

  it("persists valid answers, rejects stale writes and fences replaced writer sessions", async () => {
    const { consentId } = await grant();
    const input = startInput(consentId!);
    const { attempt } = await start(input);
    const save = (change = {}, time = available + 1000) => at(time, tx => saveExamAnswer(tx, student, attempt.id, {
      writerKey: input.writerKey, leaseEpoch: attempt.leaseEpoch, expectedRevision: 0, questionId: "fixture-mcq",
      answer: { kind: "option", optionId: "option-2" }, ...change,
    }));
    await expect(save({ answer: { kind: "option", optionId: "option-55" } })).rejects.toMatchObject({ code: "EXAM_INVALID_ANSWER" });
    await expect(save({ questionId: "missing" })).rejects.toMatchObject({ code: "EXAM_INVALID_ANSWER" });
    await expect(save({ answer: { kind: "text", text: "Inject a typed MCQ answer" } })).rejects.toMatchObject({ code: "EXAM_INVALID_ANSWER" });
    expect(await save()).toEqual({ revision: 1, savedAt: new Date(available + 1000).toISOString() });
    await expect(save()).rejects.toMatchObject({ code: "EXAM_ANSWER_STALE" });
    const refreshed = await at(available + 2000, tx => getExamAttempt(tx, student, attempt.id));
    expect(refreshed).toMatchObject({ leaseEpoch: 1, answerRevision: 1, deadlineAt: attempt.deadlineAt,
      answers: [{ questionId: "fixture-mcq", answer: { optionId: "option-2" } }] });
    const claim = { writerKey: randomUUID(), expectedEpoch: 1 };
    const rotated = await at(available + 3000, tx => claimExamWriter(tx, student, attempt.id, claim));
    const repeated = await at(available + 4000, tx => claimExamWriter(tx, student, attempt.id, claim));
    expect(rotated.leaseEpoch).toBe(2);
    expect(repeated.leaseEpoch).toBe(2);
    expect((await start(input, available + 5000)).writerAccepted).toBe(false);
    await expect(save({ expectedRevision: 1 }, available + 6000)).rejects.toMatchObject({ code: "EXAM_WRITER_CHANGED" });
    await expect(at(available + 6500, tx => claimExamWriter(tx, student, attempt.id, { expectedEpoch: 1, writerKey: input.writerKey })))
      .rejects.toMatchObject({ code: "EXAM_WRITER_CHANGED" });
    expect((await save({ writerKey: claim.writerKey, leaseEpoch: 2, expectedRevision: 1,
      questionId: "fixture-text", answer: { kind: "text", text: "Synthetic response" } }, available + 7000)).revision).toBe(2);
    await expect(at(available + 8000, tx => tx.query("SELECT * FROM exam_results"))).rejects.toMatchObject({ code: "42501" });
  });

  it("atomically saves a final delta, keeps one stable receipt and rejects later writes", async () => {
    const input = startInput((await grant()).consentId!);
    const { attempt } = await start(input);
    const final = { writerKey: input.writerKey, leaseEpoch: 1, finalAnswer: {
      expectedRevision: 0, questionId: "fixture-mcq", answer: { kind: "option" as const, optionId: "option-2" },
    } };
    const submit = (now: number) => complete(now, tx => submitExamAttempt(tx, student, attempt.id, final));
    await expect(complete(available + 100, tx => submitExamAttempt(tx, student, attempt.id, {
      ...final, finalAnswer: { ...final.finalAnswer, expectedRevision: 99 },
    }))).rejects.toMatchObject({ code: "EXAM_ANSWER_STALE" });
    const copies = await Promise.all([submit(available + 200), submit(available + 201)]);
    expect(copies[0]).toEqual(copies[1]);
    expect(copies[0]).toMatchObject({ reason: "normal", submittedAt: new Date(available + 200).toISOString() });
    expect((await db.query("SELECT count(*)::int AS count FROM exam_grading_jobs")).rows).toEqual([{ count: 1 }]);
    expect((await db.query("SELECT value FROM exam_answers")).rows).toEqual([{ value: final.finalAnswer.answer }]);
    await expect(at(available + 300, tx => saveExamAnswer(tx, student, attempt.id, { ...final.finalAnswer, writerKey: input.writerKey, leaseEpoch: 1 })))
      .rejects.toMatchObject({ code: "EXAM_ATTEMPT_CLOSED" });
  });

  it("reconciles once at closing, frees the active slot, and fences a crashed worker", async () => {
    const input = startInput((await grant()).consentId!);
    const { attempt } = await start(input, closes - 120_000);
    expect(await complete(closes - 1, tx => reconcileDueExams(tx))).toBe(0);
    const later = closes + 120_000;
    expect((await Promise.all([complete(later, tx => reconcileDueExams(tx)), complete(later, tx => reconcileDueExams(tx))])).sort()).toEqual([0, 1]);
    const [saved] = await complete(later, tx => listExamReceipts(tx, student));
    expect(saved?.receipt).toMatchObject({ reason: "assignment_closed", submittedAt: new Date(later).toISOString() });
    expect((await db.query("SELECT id FROM exam_attempts WHERE state <> 'finalized'")).rows).toEqual([]);
    const first = (await complete(later, claimExamGrading))!;
    const second = (await complete(later + 90_000, claimExamGrading))!;
    expect(second.run).toBe(2);
    expect(await complete(later + 90_001, tx => finishExamGrading(tx, first, null))).toBe("lease_lost");
    const third = (await complete(later + 180_000, claimExamGrading))!;
    expect(await complete(later + 180_001, tx => finishExamGrading(tx, third, null))).toBe("needs_review");
    const status = await complete(later + 200_000, tx => readExamResult(tx, student, attempt.id, true));
    expect(status).toMatchObject({ status: { grading: "needs_review", release: "pending", earliestAt: null } });
    expect(status.result).toBeUndefined();
  });

  it("holds early submissions until every published window closes, then seals and projects once", async () => {
    const paper = fixturePaper();
    const laterClose = closes + 120_000;
    const publication = examPublicationSchema.parse({
      paperId: paper.id, paperRevision: createHash("sha256").update(JSON.stringify(paperSnapshot(paper))).digest("hex"),
      publicationKey: randomUUID(), classroomIds: [roomTwo], title: "Second classroom window",
      availableAt: new Date(available).toISOString(), closesAt: new Date(laterClose).toISOString(), durationMinutes: 20,
    });
    await db.transaction(tx => publishAssignment(tx, teacher, publication));
    const input = startInput((await grant()).consentId!);
    const { attempt } = await start(input);
    await complete(available + 1000, tx => submitExamAttempt(tx, student, attempt.id, { writerKey: input.writerKey, leaseEpoch: 1 }));
    const lease = (await complete(available + 1000, claimExamGrading))!;
    const grade = await gradeExam(await complete(available + 1000, tx => loadExamGradingInput(tx, lease)));
    expect(await complete(available + 2000, tx => finishExamGrading(tx, lease, grade))).toBe("graded");
    const locked = await complete(laterClose - 1, tx => readExamResult(tx, student, attempt.id, true));
    expect(locked).toMatchObject({ status: { release: "locked", earliestAt: new Date(laterClose).toISOString() } });
    expect(locked.result).toBeUndefined();
    expect(JSON.stringify(locked)).not.toMatch(/rubric|correctAnswer|awardedMarks/i);
    expect(await complete(laterClose - 1, projectReleasedExams)).toBe(0);
    await expect(complete(laterClose, tx => readExamResult(tx, "fixture-other", attempt.id, true))).rejects.toMatchObject({ status: 404 });
    await db.query("DELETE FROM enrollments WHERE student_id = $1", [student]);
    const released = await complete(laterClose, tx => readExamResult(tx, student, attempt.id, true));
    expect(released.result).toMatchObject({ awardedMarks: 0, totalMarks: 4 });
    expect(await complete(laterClose, projectReleasedExams)).toBe(1);
    expect(await complete(laterClose, projectReleasedExams)).toBe(0);
    await expect(db.transaction(tx => publishAssignment(tx, teacher, { ...publication, publicationKey: randomUUID() })))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining("sealed") });
  });

  it("holds late submissions through the exact 15-minute boundary and unused authorized retakes", async () => {
    const submitted = closes - 60_000;
    const input = startInput((await grant()).consentId!);
    const { attempt } = await start(input, submitted - 5000);
    await complete(submitted, tx => submitExamAttempt(tx, student, attempt.id, { writerKey: input.writerKey, leaseEpoch: 1 }));
    const first = (await complete(submitted, claimExamGrading))!;
    expect(await complete(submitted + 1, tx => finishExamGrading(tx, first, null))).toBe("retry");
    expect(await complete(submitted + 60_000, claimExamGrading)).toBeNull();
    const second = (await complete(submitted + 60_001, claimExamGrading))!;
    const grade = await gradeExam(await complete(submitted + 60_002, tx => loadExamGradingInput(tx, second)));
    await complete(submitted + 60_003, tx => finishExamGrading(tx, second, grade));
    const earliest = submitted + 15 * 60_000;
    const before = await complete(earliest - 1, tx => readExamResult(tx, student, attempt.id, true));
    expect(before).toMatchObject({ status: { release: "locked", earliestAt: new Date(earliest).toISOString() } });
    await db.query(
      `INSERT INTO exam_retake_grants (id, participation_id, assignment_id, student_id, consent_id, issued_by,
        extra_attempts, remaining_attempts, reason, valid_from, expires_at)
       SELECT $1, participation_id, assignment_id, student_id, consent_id, $2, 1, 1, 'Synthetic retake', $3, $4 FROM exam_attempts WHERE id = $5`,
      [randomUUID(), teacher, new Date(submitted), new Date(earliest + 1), attempt.id],
    );
    expect((await complete(earliest, tx => readExamResult(tx, student, attempt.id))).status).toMatchObject({ release: "pending", earliestAt: null });
    expect((await complete(earliest + 1, tx => readExamResult(tx, student, attempt.id))).status.release).toBe("released");
  });

  it("requires preflight, conceals monitored questions on refresh and prevents writer takeover", async () => {
    await enableIntegrity();
    const input = startInput((await grant()).consentId!);
    await expect(start(input)).rejects.toMatchObject({ code: "EXAM_PREFLIGHT_REQUIRED" });
    expect((await db.query("SELECT id FROM exam_attempts")).rows).toEqual([]);
    const opened = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    expect(opened.attempt.questions.length).toBeGreaterThan(0);
    const refreshed = await complete(available + 1, tx => getExamAttempt(tx, student, opened.attempt.id));
    expect(refreshed).toMatchObject({ questions: [], answers: [], deadlineAt: opened.attempt.deadlineAt });
    const wrongWriter = await complete(available + 2, tx => startExamAttempt(tx, student, assignment,
      { ...input, writerKey: randomUUID() }, true));
    expect(wrongWriter).toMatchObject({ replayed: true, writerAccepted: false, attempt: { questions: [], answers: [] } });
    await expect(complete(available + 3, tx => claimExamWriter(tx, student, opened.attempt.id, { expectedEpoch: 1, writerKey: randomUUID() })))
      .rejects.toMatchObject({ code: "EXAM_RECOVERY_REQUIRED" });
  });

  it("commits one observation, durable answers and one grading job, then recovers the same private receipt", async () => {
    await enableIntegrity();
    const input = startInput((await grant()).consentId!);
    const { attempt } = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    const incident = { clientEventId: randomUUID(), event: "copy" as const, writerKey: input.writerKey, leaseEpoch: 1,
      finalAnswer: { expectedRevision: 0, questionId: "fixture-mcq", answer: { kind: "option" as const, optionId: "option-2" } } };
    await expect(complete(available + 800, tx => reportExamIncident(tx, "fixture-other", attempt.id, incident)))
      .rejects.toMatchObject({ status: 404 });
    await expect(complete(available + 900, tx => reportExamIncident(tx, student, attempt.id, { ...incident, leaseEpoch: 2 })))
      .rejects.toMatchObject({ code: "EXAM_WRITER_CHANGED" });
    const [first, correlated] = await Promise.all([
      complete(available + 2000, tx => reportExamIncident(tx, student, attempt.id, incident)),
      complete(available + 2001, tx => reportExamIncident(tx, student, attempt.id, {
        ...incident, event: "hidden", clientEventId: randomUUID(),
      })),
    ]);
    expect(correlated).toEqual(first);
    expect(first).toMatchObject({ reason: "integrity" });
    expect(await complete(available + 2200, tx => reportExamIncident(tx, student, attempt.id, incident))).toEqual(first);
    expect(await complete(available + 2200, tx => submitExamAttempt(tx, student, attempt.id, incident))).toEqual(first);
    expect((await db.query("SELECT count(*)::int AS count FROM exam_grading_jobs")).rows).toEqual([{ count: 1 }]);
    expect((await db.query("SELECT event_type, classification, action, saved_answer_count FROM exam_integrity_incidents")).rows)
      .toEqual([{ event_type: "copy", classification: "client_observation", action: "finalized", saved_answer_count: 1 }]);
    const { status, result } = await complete(available + 2201, tx => readExamResult(tx, student, attempt.id, true));
    expect(status).toMatchObject({ release: "pending", incident: { event: "copy", elapsedSeconds: 2, savedAnswerCount: 1 } });
    expect(result).toBeUndefined();
    await expect(at(available + 2202, tx => saveExamAnswer(tx, student, attempt.id, {
      ...incident.finalAnswer, writerKey: input.writerKey, leaseEpoch: 1,
    }))).rejects.toMatchObject({ code: "EXAM_ATTEMPT_CLOSED" });
    await expect(complete(available + 2300, tx => tx.query("DELETE FROM exam_integrity_incidents")))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("keeps normal and expiry receipts authoritative when a late event arrives", async () => {
    await enableIntegrity();
    const input = startInput((await grant()).consentId!);
    const { attempt } = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    const incident = { clientEventId: randomUUID(), event: "paste" as const, writerKey: input.writerKey, leaseEpoch: 1 };
    const normal = await complete(available + 5, tx => submitExamAttempt(tx, student, attempt.id, incident));
    expect(await complete(available + 6, tx => reportExamIncident(tx, student, attempt.id, incident))).toEqual(normal);
    expect(normal.reason).toBe("normal");
    const paper = fixturePaper();
    const another = await db.transaction(tx => publishAssignment(tx, teacher, examPublicationSchema.parse({
      paperId: paper.id, paperRevision: createHash("sha256").update(JSON.stringify(paperSnapshot(paper))).digest("hex"),
      publicationKey: randomUUID(), classroomIds: [roomOne], title: "Later fixture",
      availableAt: new Date(available).toISOString(), closesAt: new Date(closes).toISOString(), durationMinutes: 20,
    })));
    const assignmentId = another.assignment.id;
    const consent = await complete(available + 7, tx => changeExamConsent(tx, student, assignmentId, {
      action: "grant", classroomId: roomOne, consentVersion: 1, rulesVersion: 1,
      acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true, expectedConsentId: null,
    }));
    const next = startInput(consent.consentId!);
    const live = await complete(closes - 2000, tx => startExamAttempt(tx, student, assignmentId, next, true));
    const deadline = await complete(closes, tx => reportExamIncident(tx, student, live.attempt.id, {
      ...incident, writerKey: next.writerKey, clientEventId: randomUUID(),
    }));
    expect(deadline.reason).toBe("assignment_closed");
    expect((await db.query("SELECT id FROM exam_integrity_incidents")).rows).toEqual([]);
  });

  it("coalesces contacts, rotates two recoveries and finalizes offline at the exact cutoff", async () => {
    await enableRecovery();
    const input = startInput((await grant()).consentId!);
    const { attempt } = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    const call = (offset: number) => complete(available + offset, tx => heartbeatExam(tx, student, attempt.id, { ...input, leaseEpoch: 1 }));
    expect((await call(4000)).lastSeenAt).toBe(attempt.startedAt);
    expect((await call(15_000)).lastSeenAt).toBe(new Date(available + 15_000).toISOString());
    const first = { expectedEpoch: 1, writerKey: randomUUID() };
    await expect(complete(available + 59_999, tx => recoverExam(tx, student, attempt.id, first)))
      .rejects.toMatchObject({ code: "EXAM_RECOVERY_NOT_YET" });
    expect((await call(60_000)).state).toBe("interrupted");
    const [recovered, retry] = await Promise.all([
      complete(available + 60_000, tx => recoverExam(tx, student, attempt.id, first)),
      complete(available + 60_001, tx => recoverExam(tx, student, attempt.id, first)),
    ]);
    expect(recovered).toMatchObject({ id: attempt.id, deadlineAt: attempt.deadlineAt, leaseEpoch: 2, recoveriesRemaining: 1 });
    expect(retry.leaseEpoch).toBe(2);
    await expect(call(61_000)).rejects.toMatchObject({ code: "EXAM_WRITER_CHANGED" });
    const second = await complete(available + 105_000, tx => recoverExam(tx, student, attempt.id, { expectedEpoch: 2, writerKey: randomUUID() }));
    expect(second.recoveriesRemaining).toBe(0);
    await expect(complete(available + 150_000, tx => recoverExam(tx, student, attempt.id, { expectedEpoch: 3, writerKey: randomUUID() })))
      .rejects.toMatchObject({ code: "EXAM_RECOVERY_EXPIRED" });
    expect(await complete(available + 224_999, tx => reconcileDueExams(tx))).toBe(0);
    expect(await complete(available + 225_000, tx => reconcileDueExams(tx))).toBe(1);
    const [receipt] = await complete(available + 225_001, tx => listExamReceipts(tx, student));
    expect(receipt?.receipt).toMatchObject({ reason: "interruption", submittedAt: new Date(available + 225_000).toISOString() });
    expect((await db.query("SELECT count(*)::int AS count FROM exam_interruptions")).rows).toEqual([{ count: 3 }]);
    expect((await db.query("SELECT id FROM exam_integrity_incidents")).rows).toEqual([]);
  });

  it("preserves acknowledged text across separate idempotent attachment uploads and grades the persisted image", async () => {
    await enableOversight();
    // This isolated case recreates records from the era before uploads were retired.
    await db.exec(`GRANT INSERT, DELETE ON exam_answer_attachments TO exam_completion_runtime;
      GRANT UPDATE (mime_type, content) ON exam_answer_attachments TO exam_completion_runtime;`);
    const input = startInput((await grant()).consentId!);
    const { attempt } = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    const text = { kind: "text" as const, text: "Synthetic work" };
    await complete(available + 1, tx => saveExamAnswer(tx, student, attempt.id, {
      ...input, leaseEpoch: 1, questionId: "fixture-text", expectedRevision: 0, answer: text,
    }));
    expect((await complete(available + 1, tx => saveExamAnswer(tx, student, attempt.id, {
      ...input, leaseEpoch: 1, questionId: "fixture-text", expectedRevision: 0, answer: text,
    }))).revision).toBe(1);
    const photo = { writerKey: input.writerKey, leaseEpoch: 1, expectedRevision: 1, questionId: "fixture-text",
      file: { mimeType: "image/png" as const, base64Data: SYNTHETIC_PNG } };
    await expect(complete(available + 2, tx => changeExamAttachment(tx, "fixture-other", attempt.id, photo))).rejects.toMatchObject({ status: 404 });
    await expect(complete(available + 2, tx => changeExamAttachment(tx, student, attempt.id, { ...photo, questionId: "fixture-mcq" })))
      .rejects.toMatchObject({ code: "EXAM_ATTACHMENT_QUESTION" });
    expect((await complete(available + 2, tx => changeExamAttachment(tx, student, attempt.id, photo))).revision).toBe(2);
    expect((await complete(available + 3, tx => changeExamAttachment(tx, student, attempt.id, photo))).revision).toBe(2);
    expect((await complete(available + 4, tx => changeExamAttachment(tx, student, attempt.id, { ...photo, expectedRevision: 2, file: null }))).revision).toBe(3);
    expect((await complete(available + 5, tx => changeExamAttachment(tx, student, attempt.id, { ...photo, expectedRevision: 3 }))).revision).toBe(4);
    await complete(available + 6, tx => submitExamAttempt(tx, student, attempt.id, photo));
    await expect(complete(available + 7, tx => changeExamAttachment(tx, student, attempt.id, { ...photo, file: null })))
      .rejects.toMatchObject({ code: "EXAM_ATTEMPT_CLOSED" });
    const lease = (await complete(available + 7, claimExamGrading))!;
    const work = await complete(available + 7, tx => loadExamGradingInput(tx, lease));
    expect(work.answers).toEqual([{ question_id: "fixture-text", value: text }]);
    gemini.mockResolvedValueOnce({ data: { evaluations: [{
      questionId: "fixture-text", marksAwarded: 1, correctness: "partial", explanation: "Some credit.",
      recommendedRevision: "Practice this topic.", constructiveFeedback: "Add more reasoning.",
    }] } });
    const grade = await gradeExam(work);
    expect(grade).toMatchObject({ awardedMarks: 1, method: "rubric" });
    await complete(available + 8, tx => finishExamGrading(tx, lease, grade));
    const getFile = (tx: ExamTransaction) => teacherExamAttachment(tx, teacher, assignment, attempt.id, "fixture-text");
    const file = await complete(available + 9, getFile);
    expect(file.mime).toBe("image/png");
    expect(Buffer.from(file.bytes).toString("base64")).toBe(SYNTHETIC_PNG);
    await complete(available + 10, tx => changeExamConsent(tx, student, assignment, {
      action: "withdraw", classroomId: roomOne, expectedConsentId: input.consentId,
    }));
    await expect(complete(available + 11, getFile)).rejects.toMatchObject({ status: 404 });
    const latest = gemini.mock.lastCall?.[0] as { parts: { inlineData?: { data: string } }[] };
    expect(latest.parts.find(part => part.inlineData)?.inlineData?.data).toBe(SYNTHETIC_PNG);
  });

  it("gives a delivered integrity incident priority over recovery but fences the previous writer after rotation", async () => {
    await enableRecovery();
    const input = startInput((await grant()).consentId!);
    const { attempt } = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    const newWriter = { expectedEpoch: 1, writerKey: randomUUID() };
    await complete(available + 45_000, tx => recoverExam(tx, student, attempt.id, newWriter));
    const observation = { clientEventId: randomUUID(), event: "hidden" as const, writerKey: input.writerKey, leaseEpoch: 1 };
    await expect(complete(available + 45_001, tx => reportExamIncident(tx, student, attempt.id, observation)))
      .rejects.toMatchObject({ code: "EXAM_WRITER_CHANGED" });
    await complete(available + 90_000, tx => reconcileDueExams(tx));
    const receipt = await complete(available + 90_001, tx => reportExamIncident(tx, student, attempt.id, {
      ...observation, writerKey: newWriter.writerKey, leaseEpoch: 2,
    }));
    expect(receipt.reason).toBe("integrity");
    await expect(complete(available + 90_002, tx => recoverExam(tx, student, attempt.id, { expectedEpoch: 2, writerKey: randomUUID() })))
      .rejects.toMatchObject({ code: "EXAM_ATTEMPT_CLOSED" });
  });

  it("grants, revokes and atomically consumes retakes, preserving prior attempts and embargoes", async () => {
    await enableRecovery();
    const input = startInput((await grant()).consentId!);
    const { attempt } = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    await complete(available + 500, tx => submitExamAttempt(tx, student, attempt.id, { writerKey: input.writerKey, leaseEpoch: 1 }));
    const lease = (await complete(available + 600, claimExamGrading))!;
    const grade = await gradeExam(await complete(available + 601, tx => loadExamGradingInput(tx, lease)));
    await complete(available + 602, tx => finishExamGrading(tx, lease, grade));
    const details = await complete(closes + 100, tx => listTeacherRetakes(tx, teacher, assignment));
    const participationId = details.participants[0]!.id;
    expect(details.participants[0]?.score).toEqual({ awarded: 0, possible: 4 });
    const request = { action: "grant" as const, assignmentId: assignment, participationId,
      requestKey: randomUUID(), extraAttempts: 1, reason: "Synthetic review" };
    await expect(complete(closes + 100, tx => changeTeacherRetake(tx, "fixture-other", request))).rejects.toMatchObject({ status: 404 });
    await expect(complete(closes + 100, tx => changeTeacherRetake(tx, teacher, {
      ...request, expiresAt: new Date(closes + 48 * 3_600_000 + 1).toISOString(),
    }))).rejects.toMatchObject({ code: "EXAM_RETAKE_DEADLINE" });
    const first = await complete(closes + 100, tx => changeTeacherRetake(tx, teacher, request));
    expect(first.grant?.expiresAt).toBe(new Date(closes + 100 + 7_200_000).toISOString());
    expect((await complete(closes + 101, tx => readExamResult(tx, student, attempt.id))).status.release).toBe("pending");
    await complete(closes + 110, tx => changeTeacherRetake(tx, teacher, { action: "revoke", assignmentId: assignment, grantId: first.grant!.id }));
    const second = await complete(closes + 120, tx => changeTeacherRetake(tx, teacher, { ...request, requestKey: randomUUID(),
      expiresAt: new Date(closes + 180_000).toISOString() }));
    const retake = { ...startInput(input.consentId), retakeGrantId: second.grant!.id };
    const [one, replay] = await Promise.all([
      complete(closes + 140, tx => startExamAttempt(tx, student, assignment, retake, true)),
      complete(closes + 141, tx => startExamAttempt(tx, student, assignment, retake, true)),
    ]);
    expect(one.attempt.id).not.toBe(attempt.id);
    expect(replay.attempt.id).toBe(one.attempt.id);
    expect(one.attempt.deadlineAt).toBe(second.grant?.expiresAt);
    expect((await complete(closes + 142, tx => readExamResult(tx, student, attempt.id))).status.release).toBe("pending");
    await complete(closes + 150, tx => submitExamAttempt(tx, student, one.attempt.id, { writerKey: retake.writerKey, leaseEpoch: 1 }));
    expect((await complete(closes + 151, tx => readExamResult(tx, student, attempt.id))).status.release).toBe("released");
    expect((await complete(closes + 152, tx => readExamResult(tx, student, one.attempt.id))).status.release).toBe("pending");
    await expect(complete(closes + 153, tx => changeTeacherRetake(tx, teacher, { ...request, requestKey: randomUUID() })))
      .rejects.toMatchObject({ code: "EXAM_PAPER_SEALED" });
    const retakeLease = (await complete(closes + 154, claimExamGrading))!;
    const retakeGrade = await gradeExam(await complete(closes + 154, tx => loadExamGradingInput(tx, retakeLease)));
    await complete(closes + 155, tx => finishExamGrading(tx, retakeLease, retakeGrade));
    expect(await complete(closes + 156, projectReleasedExams)).toBe(1);
    expect((await complete(closes + 156, tx => listExamReceipts(tx, student)))[0]?.score).toBeNull();
    expect((await complete(closes + 900_150, tx => readExamResult(tx, student, one.attempt.id))).status.release).toBe("released");
    expect(await complete(closes + 900_151, projectReleasedExams)).toBe(1);
    expect(await complete(closes + 900_152, projectReleasedExams)).toBe(0);
    expect((await db.query("SELECT attempt_id, attempt_number FROM exam_learning_projections")).rows)
      .toEqual([{ attempt_id: one.attempt.id, attempt_number: 2 }]);
    expect((await db.query("SELECT attempt_number FROM exam_attempts ORDER BY attempt_number")).rows)
      .toEqual([{ attempt_number: 1 }, { attempt_number: 2 }]);
  });

  it("invalidates unused authorization after consent withdrawal and preserves the student's private result", async () => {
    await enableRecovery();
    const input = startInput((await grant()).consentId!);
    const { attempt } = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    await complete(available + 1, tx => submitExamAttempt(tx, student, attempt.id, { writerKey: input.writerKey, leaseEpoch: 1 }));
    const lease = (await complete(available + 2, claimExamGrading))!;
    const grade = await gradeExam(await complete(available + 2, tx => loadExamGradingInput(tx, lease)));
    await complete(available + 3, tx => finishExamGrading(tx, lease, grade));
    const teacherView = await complete(available + 4, tx => listTeacherRetakes(tx, teacher, assignment));
    const { grant: oldGrant } = await complete(available + 5, tx => changeTeacherRetake(tx, teacher, {
      action: "grant", assignmentId: assignment, participationId: teacherView.participants[0]!.id,
      requestKey: randomUUID(), extraAttempts: 1, reason: "Synthetic exam retry",
    }));
    expect((await complete(available + 6, tx => discoverAssignments(tx, student, assignment)))[0]?.retake?.id).toBe(oldGrant?.id);
    await complete(available + 7, tx => changeExamConsent(tx, student, assignment, {
      action: "withdraw", classroomId: roomOne, expectedConsentId: input.consentId,
    }));
    const replacement = await complete(available + 8, tx => changeExamConsent(tx, student, assignment, {
      action: "grant", classroomId: roomOne, expectedConsentId: null, consentVersion: 1, rulesVersion: 1,
      acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true,
    }));
    expect((await complete(available + 9, tx => listTeacherRetakes(tx, teacher, assignment))).participants).toEqual([]);
    expect((await complete(available + 9, tx => discoverAssignments(tx, student, assignment)))[0]?.retake).toBeUndefined();
    await expect(complete(available + 10, tx => startExamAttempt(tx, student, assignment, {
      ...startInput(replacement.consentId!), retakeGrantId: oldGrant!.id,
    }, true))).rejects.toMatchObject({ code: "EXAM_RETAKE_UNAVAILABLE" });
    expect((await complete(closes, tx => readExamResult(tx, student, attempt.id, true))).status.release).toBe("released");
  });

  it("limits teacher records and exports to the original active consent, including a withdrawal during protected reads", async () => {
    await enableOversight();
    await db.exec("INSERT INTO users (uid,email,role,email_verified,data) VALUES ('fixture-other-teacher','other-teacher@example.test','teacher',true,'{}')");
    const input = startInput((await grant()).consentId!);
    const { attempt } = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    const read = (tx: ExamTransaction, actor = teacher, id = assignment) => teacherSubmissions(tx, actor, id, { page: 1, sort: "name" });
    expect((await complete(available, tx => teacherAssignments(tx, teacher, { page: 1, q: "midterm" }))).assignments[0]).toMatchObject({ title: "Synthetic Midterm", summary: null });
    expect((await complete(available, tx => teacherAssignments(tx, teacher, { page: 2 }))).assignments).toEqual([]);
    expect((await complete(available, tx => teacherExamOverview(tx, teacher, assignment))).suppression).toBe("small-cohort");
    expect((await complete(available, tx => read(tx))).submissions[0]).toMatchObject({ status: "in_progress", savedCount: null, score: null });
    expect((await complete(available, tx => teacherSubmissions(tx, teacher, assignment, {
      page: 1, classroom: roomTwo, sort: "name",
    }))).submissions).toEqual([]);
    const expired = randomUUID();
    await expect(complete(available, tx => read(tx, "fixture-other-teacher"))).rejects.toMatchObject({ status: 404 });
    await expect(complete(available, tx => teacherExamAttempt(tx, teacher, expired, attempt.id, 1))).rejects.toMatchObject({ status: 404 });
    await expect(complete(available, tx => teacherIncidentExport(tx, "fixture-other-teacher", assignment, 1))).rejects.toMatchObject({ status: 404 });

    const receipt = await complete(available + 100, tx => reportExamIncident(tx, student, attempt.id, {
      event: "hidden", clientEventId: randomUUID(), writerKey: input.writerKey, leaseEpoch: 1,
    }));
    expect(receipt.reason).toBe("integrity");
    const lease = (await complete(available + 200, claimExamGrading))!;
    const grade = await gradeExam(await complete(available + 201, tx => loadExamGradingInput(tx, lease)));
    await complete(available + 202, tx => finishExamGrading(tx, lease, grade));
    const detail = (tx: ExamTransaction) => teacherExamAttempt(tx, teacher, assignment, attempt.id, 1);
    const view = await complete(available + 300, detail);
    expect(view).toMatchObject({
      grade: { awarded: 0, possible: 4, releasedAt: null, questions: [{ options: ["Oxygen", "Helium", "Hydrogen"] }, {}] },
      latestScore: { awarded: 0, possible: 4 }, reason: "integrity",
    });
    expect(view.incidents[0]).toMatchObject({ event: "hidden", action: "finalized" });
    expect((await complete(available + 301, tx => teacherIncidentExport(tx, teacher, assignment, 1))).rows[0]?.event).toBe("hidden");
    expect(JSON.stringify(view)).not.toContain("Hidden rubric fixture");
    const review = { incidentId: view.incidents[0]!.id, requestKey: randomUUID(), outcome: "insufficient_evidence" as const, remarks: "Synthetic note" };
    await expect(complete(available + 302, tx => reviewTeacherIncident(tx, "fixture-other-teacher", assignment, attempt.id, review)))
      .rejects.toMatchObject({ status: 404 });
    await complete(available + 303, tx => reviewTeacherIncident(tx, teacher, assignment, attempt.id, review));
    await complete(available + 304, tx => reviewTeacherIncident(tx, teacher, assignment, attempt.id, review));
    await complete(available + 305, tx => reviewTeacherIncident(tx, teacher, assignment, attempt.id, {
      ...review, requestKey: randomUUID(), outcome: "technical",
    }));
    const afterReview = await complete(available + 306, detail);
    expect(afterReview.reviews.map(r => r.outcome)).toEqual(["technical", "insufficient_evidence"]);
    expect(afterReview.incidents).toEqual(view.incidents);
    expect(afterReview.grade).toEqual(view.grade);
    expect(afterReview.state).toBe("finalized");
    expect((await complete(available + 307, tx => readExamResult(tx, student, attempt.id))).status.release).toBe("locked");

    async function changeDuringRead<T>(operation: (tx: ExamTransaction) => Promise<T>, queryMarker: string) {
      return complete(available + 400, tx => operation({
        async query<Row extends Record<string, unknown>>(sql: string, args?: unknown[]) {
          const result = await tx.query<Row>(sql, args);
          if (sql.includes(queryMarker)) {
            await tx.query("UPDATE exam_participation_consents SET withdrawn_at = clock_timestamp() WHERE id = $1", [input.consentId]);
          }
          return result;
        },
      }));
    }
    await expect(changeDuringRead(detail, "SELECT grading_payload, graded_at")).rejects.toMatchObject({ code: "EXAM_CONSENT_CHANGED" });
    await expect(changeDuringRead(tx => teacherIncidentExport(tx, teacher, assignment, 1), "LIMIT 101 OFFSET"))
      .rejects.toMatchObject({ code: "EXAM_CONSENT_CHANGED" });
    await complete(available + 500, tx => changeExamConsent(tx, student, assignment, {
      action: "withdraw", classroomId: roomOne, expectedConsentId: input.consentId,
    }));
    expect((await complete(available + 501, tx => read(tx))).submissions).toEqual([]);
    expect((await complete(available + 501, tx => teacherIncidentExport(tx, teacher, assignment, 1))).rows).toEqual([]);
    await grant();
    expect((await complete(available + 502, tx => read(tx))).submissions[0]?.status).toBe("not_started");
    await expect(complete(available + 502, detail)).rejects.toMatchObject({ status: 404 });
    await writeEnrollment(roomOne, "replacement-enrollment", "replacement-sharing");
    expect((await complete(available + 510, tx => read(tx))).submissions).toEqual([]);
    await db.query("UPDATE users SET email_verified = false WHERE uid = $1", [teacher]);
    await expect(complete(available + 511, tx => read(tx))).rejects.toMatchObject({ status: 404 });
  });

  it("audits close and archive, allows active attempts to finish and preserves the original embargo", async () => {
    await enableOversight();
    const input = startInput((await grant()).consentId!);
    const { attempt } = await complete(available, tx => startExamAttempt(tx, student, assignment, input, true));
    const mutation = (action: "cancel" | "close" | "archive", key = randomUUID(), time = available + 100) =>
      complete(time, tx => changeTeacherAssignment(tx, teacher, assignment, { action, confirmed: true, requestKey: key }));
    await expect(mutation("cancel")).rejects.toMatchObject({ code: "EXAM_ALREADY_STARTED" });
    await expect(mutation("archive")).rejects.toMatchObject({ code: "EXAM_TRANSITION_INVALID" });
    const key = randomUUID();
    const closed = await mutation("close", key);
    expect(await mutation("close", key)).toEqual(closed);
    await expect(complete(available + 105, tx => startExamAttempt(tx, student, assignment, startInput(input.consentId), true)))
      .rejects.toMatchObject({ code: "EXAM_WINDOW_CLOSED" });
    expect((await complete(available + 107, tx => submitExamAttempt(tx, student, attempt.id, { writerKey: input.writerKey, leaseEpoch: 1 }))).reason).toBe("normal");
    const lease = (await complete(available + 108, claimExamGrading))!;
    const grade = await gradeExam(await complete(available + 109, tx => loadExamGradingInput(tx, lease)));
    await complete(available + 110, tx => finishExamGrading(tx, lease, grade));
    await mutation("archive", randomUUID(), available + 111);
    const overview = await complete(available + 112, tx => teacherExamOverview(tx, teacher, assignment));
    expect(overview).toMatchObject({ assignment: { status: "archived", closesAt: new Date(closes).toISOString() },
      actions: [{ action: "archive" }, { action: "close" }] });
    expect((await complete(available + 113, tx => readExamResult(tx, student, attempt.id))).status.release).toBe("locked");
    expect((await complete(closes + 1, tx => readExamResult(tx, student, attempt.id, true))).status.release).toBe("released");
  });

  it("audits cancellation before any attempt and prevents a later start", async () => {
    await enableOversight();
    const input = startInput((await grant()).consentId!);
    const canceled = await complete(available, tx => changeTeacherAssignment(tx, teacher, assignment, {
      action: "cancel", confirmed: true, requestKey: randomUUID(),
    }));
    expect(canceled.state).toBe("cancelled");
    await expect(complete(available + 10, tx => startExamAttempt(tx, student, assignment, input, true)))
      .rejects.toMatchObject({ code: "EXAM_WINDOW_CLOSED" });
    expect((await db.query("SELECT action FROM exam_assignment_actions")).rows).toEqual([{ action: "cancel" }]);
  });
  it("paginates shared practice from the same enrollment and consent and excludes legacy and private records", async () => {
    await enableOversight();
    const member = randomUUID(), consent = randomUUID();
    await writeEnrollment(roomOne, member, consent);
    const persisted = { ownerUserId: student, mode: "student", assessmentTitle: "Fixture practice",
      classroomContext: { classroomId: roomOne, teacherId: teacher, enrollmentId: member, consentId: consent } };
    for (let index = 0; index < 15; index++) {
      const data = index === 12 ? { ...persisted, classroomContext: undefined } :
        index === 13 ? { ...persisted, classroomContext: { ...persisted.classroomContext, consentId: randomUUID() } } : persisted;
      await db.query(
        `INSERT INTO assessment_results (id,owner_user_id,assessment_id,shared_with_classroom,is_preview,percentage,submitted_at,data)
         VALUES ($1,$2,$1,$3,false,50,$4,$5)`,
        [`fixture-practice-${index}`, student, index !== 14, new Date(available + index), JSON.stringify(data)],
      );
    }
    const read = (page: number, classroom = roomOne) => complete(available + 30, tx =>
      sharedPracticeHistory(tx, teacher, { classroom, enrollment: member, page }));
    expect(await read(1)).toMatchObject({ hasMore: true, results: [{ id: "fixture-practice-11" }, ...Array.from({ length: 9 }, () => ({}))] });
    expect(await read(2)).toMatchObject({ hasMore: false, results: [{ id: "fixture-practice-1" }, { id: "fixture-practice-0" }] });
    await expect(read(1, roomTwo)).rejects.toMatchObject({ statusCode: 404 });
    await writeEnrollment(roomOne, member);
    await expect(read(1)).rejects.toMatchObject({ statusCode: 404 });
    await writeEnrollment(roomOne, member, randomUUID());
    expect((await read(1)).results).toEqual([]);
  });
  it("computes persisted analytics across at least five authorized participants and excludes a sixth private grade", async () => {
    await enableOversight();
    for (let index = 0; index < 6; index++) {
      const uid = `fixture-cohort-${index}`;
      await db.query("INSERT INTO users (uid,email,role,email_verified,data) VALUES ($1,$2,'student',true,'{}')", [uid, `${uid}@example.test`]);
      await writeEnrollment(roomOne, randomUUID(), randomUUID(), uid);
      const { consentId } = await grant({ studentId: uid });
      const input = startInput(consentId!);
      const { attempt } = await complete(available, tx => startExamAttempt(tx, uid, assignment, input, true));
      if (index > 0) await complete(available + 10, tx => saveExamAnswer(tx, uid, attempt.id, {
        ...input, leaseEpoch: 1, questionId: "fixture-mcq", expectedRevision: 0,
        answer: { kind: "option", optionId: "option-2" },
      }));
      await complete(available + 500, tx => submitExamAttempt(tx, uid, attempt.id, { writerKey: input.writerKey, leaseEpoch: 1 }));
      const lease = (await complete(available + 501, claimExamGrading))!;
      const grade = await gradeExam(await complete(available + 502, tx => loadExamGradingInput(tx, lease)));
      await complete(available + 503, tx => finishExamGrading(tx, lease, grade));
      if (index === 5) await complete(available + 504, tx => changeExamConsent(tx, uid, assignment, {
        action: "withdraw", classroomId: roomOne, expectedConsentId: consentId!,
      }));
    }
    expect(await complete(available + 600, tx => teacherExamOverview(tx, teacher, assignment))).toMatchObject({
      suppression: null, metrics: { participants: 5, counts: { normal: 5 }, participationRate: 100,
        completionRate: 100, gradedAttempts: 5, scoredStudents: 5, scores: { average: 40, median: 50, lowest: 0, highest: 50 },
        questions: [{ id: "fixture-mcq", students: 5, percent: 80 }, { id: "fixture-text", students: 5, percent: 0 }] },
    });
  });});
