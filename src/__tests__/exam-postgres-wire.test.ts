import { createHash, randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { generateStructuredWithRetry } from "@/lib/gemini/client";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "@neondatabase/serverless";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { AssessmentSchema } from "@/lib/schemas";
import { paperSnapshot } from "@/lib/exams/publication";
import { publishAssignment, type ExamTransaction } from "@/lib/exams/publication-store";
import { changeExamAttachment, changeExamConsent, heartbeatExam, recoverExam, reportExamIncident, saveExamAnswer, startExamAttempt, submitExamAttempt } from "@/lib/exams/student-store";
import { changeTeacherRetake } from "@/lib/exams/retake-store";
import { changeTeacherAssignment } from "@/lib/exams/teacher-lifecycle-store";
import { claimExamGrading, finishExamGrading, gradeExam, loadExamGradingInput } from "@/lib/exams/grading-worker";
import { runHostedExamTick } from "@/lib/exams/hosted-coordinator";
import { projectReleasedExams, readExamResult } from "@/lib/exams/result-store";
import { retryTeacherGrading, teacherExamAttachment, teacherIncidentExport } from "@/lib/exams/teacher-attempt-store";
import { teacherSubmissions } from "@/lib/exams/teacher-dashboard-store";
import { sharedPracticeSummary } from "@/lib/classrooms/practice-history";
import { reconcileDueExams } from "@/lib/exams/finalizer";
import { retryOperatorGrading } from "@/lib/exams/operator-recovery";
import { SYNTHETIC_PNG } from "./upload-fixtures";

vi.mock("@/lib/gemini/client", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/gemini/client")>(),
  generateStructuredWithRetry: vi.fn().mockRejectedValue(new Error("Synthetic wire fixtures disallow provider calls.")),
}));
const endpoint = process.env.UNITEST_EXAM_WIRE_URL;
const ownerEndpoint = process.env.UNITEST_EXAM_WIRE_OWNER_URL;
const teacher = "fixture-teacher", student = "fixture-student", classroom = "fixture-room";
const startAt = Date.UTC(2026, 10, 1, 10), closesAt = startAt + 3_600_000;
const ownerGuard = (raw: string | undefined, role: string) => {
  const url = new URL(raw ?? "");
  if (process.env.UNITEST_DISPOSABLE_WIRE !== "1" || url.protocol !== "postgresql:" ||
      url.hostname !== "127.0.0.1" || url.port !== process.env.UNITEST_WIRE_DATABASE_PORT ||
      url.pathname !== "/unitest_exam_wire" || url.username !== role) throw new Error("Isolated wire target mismatch.");
  return raw!;
};

describe.runIf(Boolean(endpoint))("disposable PostgreSQL independent exam transactions", () => {
  let owner: Pool;
  let clients: PostgresDatabaseAdapter[];
  let assignment: string;
  let membership: string;
  let sharing: string;
  let paper: ReturnType<typeof AssessmentSchema.parse>;

  beforeAll(async () => {
    const runtime = ownerGuard(endpoint, "exam_runtime");
    owner = new Pool({ connectionString: ownerGuard(ownerEndpoint, "exam_owner"), max: 3, connectionTimeoutMillis: 4_000 });
    clients = [new PostgresDatabaseAdapter(runtime), new PostgresDatabaseAdapter(runtime)];
    const probe = new Pool({ connectionString: runtime, max: 1, connectionTimeoutMillis: 4_000 });
    try { expect((await probe.query("SELECT current_user, current_database() AS db")).rows[0]).toEqual({ current_user: "exam_runtime", db: "unitest_exam_wire" }); } finally { await probe.end(); }
  });
  afterAll(async () => {
    await Promise.all([owner?.end(), ...(clients ?? []).map(db => db.close())]);
  });
  const session = <T>(index: number, now: number, action: (tx: ExamTransaction) => Promise<T>) =>
    clients[index]!.withExamStudentTransaction(async tx => {
      await tx.query("SET LOCAL search_path = fixture_clock, pg_catalog, public");
      await tx.query("SELECT set_config('unitest.fixture_time', $1, true)", [new Date(now).toISOString()]);
      return action(tx);
    });
  const at = <T>(now: number, action: (tx: ExamTransaction) => Promise<T>) => session(0, now, action);
  async function expectPgRejection(now: number, call: (tx: ExamTransaction) => Promise<unknown>, code: string) {
    let failure: unknown;
    const operation = at(now, async tx => {
      try { return await call(tx); }
      catch (error) { failure = error; throw error; }
    });
    await expect(operation).rejects.toThrow("The database is temporarily unavailable.");
    expect(failure).toMatchObject({ code });
  }
  const publish = (time = closesAt, maxAttempts = 1) => at(startAt - 5_000, tx => publishAssignment(tx, teacher, {
    paperId: paper.id, paperRevision: createHash("sha256").update(JSON.stringify(paperSnapshot(paper))).digest("hex"),
    publicationKey: randomUUID(), classroomIds: [classroom], title: "Synthetic wire exam", description: "", instructions: "",
    availableAt: new Date(startAt).toISOString(), closesAt: new Date(time).toISOString(), durationMinutes: 20, maxAttempts,
  }));
  const grantConsent = (expectedConsentId: string | null = null) => at(startAt, tx => changeExamConsent(tx, student, assignment, {
    action: "grant", classroomId: classroom, consentVersion: 1, rulesVersion: 1, expectedConsentId,
    acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true,
  }));
  const fresh = async () => ({
    classroomId: classroom, consentId: (await grantConsent()).consentId!, startKey: randomUUID(), writerKey: randomUUID(),
  });
  const begin = async () => {
    const input = await fresh();
    const { attempt } = await at(startAt, tx => startExamAttempt(tx, student, assignment, input, true));
    return { attempt, input, writer: { writerKey: input.writerKey, leaseEpoch: 1 } };
  };
  const finish = async (now = startAt + 500) => {
    const setup = await begin();
    await at(now, tx => submitExamAttempt(tx, student, setup.attempt.id, setup.writer));
    return setup;
  };
  const retakeRequest = async (extraAttempts = 1) => ({
    action: "grant" as const, assignmentId: assignment,
    participationId: (await owner.query("SELECT id FROM exam_participations WHERE assignment_id=$1", [assignment])).rows[0]!.id as string,
    requestKey: randomUUID(), reason: "Synthetic eligibility", extraAttempts,
  });
  async function enroll() {
    membership = randomUUID();
    sharing = randomUUID();
    await owner.query(`INSERT INTO enrollments (classroom_id,student_id,data) VALUES ($1,$2,$3) ON CONFLICT (classroom_id,student_id)
      DO UPDATE SET data=EXCLUDED.data`, [classroom, student, {
      id: membership, classroomId: classroom, studentId: student, teacherId: teacher, classroomName: "Wire room",
      teacherName: "Teacher", subject: "Science", studentName: "Student", studentEmail: "fixture@example.test",
      shareAssessments: true, joinedAt: new Date(startAt).toISOString(),
      consent: { id: sharing, granted: true, policyVersion: 1, recordedAt: new Date(startAt).toISOString() },
    }]);
  }
  beforeEach(async () => {
    await owner.query("TRUNCATE classroom_assignments, exam_disclosure_groups CASCADE");
    await owner.query(`INSERT INTO users(uid,email,role,email_verified,data) VALUES
      ($1,'fixture-teacher@example.test','teacher',true,'{}'),($2,'fixture-student@example.test','student',true,'{}')
      ON CONFLICT (uid) DO NOTHING`, [teacher, student]);
    await owner.query(`INSERT INTO classrooms(id,teacher_id,enrollment_code,subject,data) VALUES
      ($1,$2,'WIRETEST','Science',$3) ON CONFLICT (id) DO NOTHING`, [classroom, teacher, {
      id: classroom, teacherId: teacher, name: "Wire room", subject: "Science", enrollmentCode: "WIRETEST",
    }]);
    await enroll();
    const base = { expectedAnswer: "Helium", explanation: "Synthetic fixture", difficulty: "easy", bloomLevel: "remember",
      topic: "Elements", concept: "Elements", rubric: [{ criterion: "Reasoning", maxPoints: 2, description: "Explain clearly." }], maxMarks: 2 };
    paper = AssessmentSchema.parse({
      id: "wire-paper", ownerUserId: teacher, title: "Synthetic wire exam", subject: "Science", academicLevel: "Introductory",
      mode: "educator", educatorApproved: true, createdAt: new Date(startAt).toISOString(), durationMinutes: 20, totalMarks: 14,
      questions: [{ ...base, id: "mcq", type: "mcq", questionText: "Select a noble gas.", options: ["Oxygen", "Helium"], correctAnswer: "B" },
        ...Array.from({ length: 6 }, (_, i) => ({ ...base, id: `written-${i}`, type: "short_answer", questionText: `Explain point ${i}.`, correctAnswer: "Example" }))],
    });
    await owner.query(`INSERT INTO question_papers(id,owner_user_id,subject,educator_approved,data) VALUES ($1,$2,'Science',true,$3)
      ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data`, [paper.id, teacher, paper]);
    assignment = (await publish()).assignment.id;
  });

  // The first transaction controls the commit boundary. PostgreSQL supplies the evidence that
  // the second transaction reached a conflicting lock before the first is released.
  async function ordered<A, B>(first: (tx: ExamTransaction) => Promise<A>, second: (tx: ExamTransaction) => Promise<B>,
    now = startAt + 1_000) {
    const ready = Promise.withResolvers<number>();
    const waiting = Promise.withResolvers<number>();
    const commit = Promise.withResolvers<void>();
    const holder = session(0, now, async tx => {
      const pid = (await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      const result = await first(tx);
      ready.resolve(pid);
      await commit.promise;
      return result;
    });
    holder.catch(ready.reject);
    let contender: Promise<B> | undefined;
    try {
      const blocker = await ready.promise;
      contender = session(1, now, async tx => {
        waiting.resolve((await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid);
        return second(tx);
      });
      contender.catch(waiting.reject);
      const pid = await waiting.promise;
      expect(pid).not.toBe(blocker);
      let blocked = false;
      for (let i = 0; i < 60 && !blocked; i++) {
        blocked = (await owner.query("SELECT $1::int=ANY(pg_blocking_pids($2)) AS blocked", [blocker, pid])).rows[0]?.blocked;
        if (!blocked) await delay(10);
      }
      expect(blocked, "PostgreSQL reports an independent blocking transaction").toBe(true);
    } finally { commit.resolve(); }
    return Promise.allSettled([holder, contender!]);
  }
  async function readWhileChanging<T>(read: (tx: ExamTransaction) => Promise<T>, marker: string, change: (tx: ExamTransaction) => Promise<unknown>) {
    const reached = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const readWork = at(startAt + 2_000, tx => read({
      async query<Row extends Record<string, unknown>>(query: string, args?: unknown[]) {
        const result = await tx.query<Row>(query, args);
        if (query.includes(marker)) { reached.resolve(); await resume.promise; }
        return result;
      },
    }));
    readWork.catch(reached.reject);
    try {
      await reached.promise;
      await session(1, startAt + 2_001, change);
    } finally { resume.resolve(); }
    return readWork;
  }
  const status = (result: PromiseSettledResult<unknown>, code: string) =>
    expect(result).toMatchObject({ status: "rejected", reason: { code } });
  const action = (kind: "close" | "cancel" | "archive") => ({ action: kind, requestKey: randomUUID(), confirmed: true as const });

  it("serializes duplicate starts across separate sessions and rejects a different device key", async () => {
    const input = await fresh();
    const start = (tx: ExamTransaction) => startExamAttempt(tx, student, assignment, input, true);
    const [a, b] = await ordered(start, start);
    if (a.status !== "fulfilled" || b.status !== "fulfilled") throw new Error("Expected two successful start acknowledgements");
    expect(a.value.attempt.id).toBe(b.value.attempt.id);
    expect(b.value.replayed).toBe(true);
    await expect(session(1, startAt + 1_000, tx => startExamAttempt(tx, student, assignment, {
      ...input, startKey: randomUUID(), writerKey: randomUUID(),
    }, true))).rejects.toMatchObject({ code: "EXAM_ATTEMPTS_EXHAUSTED" });
  });

  for (const kind of ["close", "cancel"] as const) {
    it(`checks assignment state again after a concurrent ${kind} before a start`, async () => {
      const input = await fresh();
      const [, result] = await ordered(tx => changeTeacherAssignment(tx, teacher, assignment, action(kind)),
        tx => startExamAttempt(tx, student, assignment, input, true));
      status(result, "EXAM_WINDOW_CLOSED");
      expect((await owner.query("SELECT count(*)::int AS n FROM exam_attempts")).rows[0]!.n).toBe(0);
    });
  }

  it("reproduces stale assignment state in the former joined lock query", async () => {
    const [, oldRead] = await ordered(tx => changeTeacherAssignment(tx, teacher, assignment, action("close")), async tx => {
      const { rows } = await tx.query(
        `SELECT a.state FROM classroom_assignments a JOIN exam_paper_snapshots s ON s.id=a.snapshot_id
         JOIN exam_disclosure_groups g ON g.id=s.group_id WHERE a.id=$1 FOR UPDATE OF g`, [assignment],
      );
      const fresh = await tx.query("SELECT state FROM classroom_assignments WHERE id=$1", [assignment]);
      return [rows[0]?.state, fresh.rows[0]?.state];
    });
    expect(oldRead).toMatchObject({ status: "fulfilled", value: ["published", "closed"] });
  });

  it("rejects a grant queued behind closure using a fresh assignment snapshot", async () => {
    await finish();
    const request = await retakeRequest();
    const [, result] = await ordered(tx => changeTeacherAssignment(tx, teacher, assignment, action("close")),
      tx => changeTeacherRetake(tx, teacher, request));
    status(result, "EXAM_PAPER_SEALED");
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_retake_grants")).rows[0]!.n).toBe(0);
  });

  it("serializes save, normal submit and duplicate or late integrity requests", async () => {
    const { attempt, writer } = await begin();
    const [saved, submitted] = await ordered(tx => saveExamAnswer(tx, student, attempt.id, {
      ...writer, questionId: "mcq", expectedRevision: 0, answer: { kind: "option", optionId: "option-2" },
    }), tx => submitExamAttempt(tx, student, attempt.id, writer));
    expect(saved).toMatchObject({ status: "fulfilled" });
    expect(submitted).toMatchObject({ status: "fulfilled", value: { reason: "normal" } });
    const again = await at(startAt + 1_100, tx => reportExamIncident(tx, student, attempt.id, {
      ...writer, event: "hidden", clientEventId: randomUUID(),
    }));
    expect(again.reason).toBe("normal");
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_grading_jobs")).rows[0]!.n).toBe(1);
  });

  it("finalizes interruption once at the cutoff and denies heartbeat and recovery", async () => {
    const { attempt, writer } = await begin();
    const cutoff = startAt + 120_000;
    const [, heartbeat] = await ordered(tx => reconcileDueExams(tx),
      tx => heartbeatExam(tx, student, attempt.id, writer), cutoff);
    status(heartbeat, "EXAM_ATTEMPT_CLOSED");
    await expect(at(cutoff + 1, tx => recoverExam(tx, student, attempt.id, {
      expectedEpoch: 1, writerKey: randomUUID(),
    }))).rejects.toMatchObject({ code: "EXAM_ATTEMPT_CLOSED" });
  });

  it("serializes duplicate recovery and rejects previous-writer saves and incidents", async () => {
    const { attempt, writer } = await begin();
    const recover = { expectedEpoch: 1, writerKey: randomUUID() };
    const [first, replay] = await ordered(tx => recoverExam(tx, student, attempt.id, recover),
      tx => recoverExam(tx, student, attempt.id, recover), startAt + 46_000);
    expect(first).toMatchObject({ status: "fulfilled", value: { leaseEpoch: 2, deadlineAt: attempt.deadlineAt } });
    expect(replay).toMatchObject({ status: "fulfilled", value: { leaseEpoch: 2 } });
    await expect(at(startAt + 47_000, tx => reportExamIncident(tx, student, attempt.id, {
      ...writer, event: "hidden", clientEventId: randomUUID(),
    }))).rejects.toMatchObject({ code: "EXAM_WRITER_CHANGED" });
  });

  it("holds a durable cap after revoke, consume and consent replacement", async () => {
    assignment = (await publish(closesAt, 2)).assignment.id;
    const { input } = await finish();
    const request = await retakeRequest(3);
    const [grant, over] = await ordered(tx => changeTeacherRetake(tx, teacher, request),
      tx => changeTeacherRetake(tx, teacher, { ...request, requestKey: randomUUID() }));
    status(over, "EXAM_RETAKE_LIMIT");
    if (grant.status !== "fulfilled" || !grant.value.grant) throw new Error("Expected grant");
    const id = grant.value.grant.id;
    const retry = { ...input, startKey: randomUUID(), retakeGrantId: id };
    const [started, revoked] = await ordered(tx => startExamAttempt(tx, student, assignment, retry, true),
      tx => changeTeacherRetake(tx, teacher, { action: "revoke", assignmentId: assignment, grantId: id }), startAt + 2_000);
    if (started.status !== "fulfilled") throw new Error("Expected retake");
    expect(revoked).toMatchObject({ status: "fulfilled" });
    await at(startAt + 2_500, tx => submitExamAttempt(tx, student, started.value.attempt.id, { writerKey: input.writerKey, leaseEpoch: 1 }));
    await expect(at(startAt + 2_600, tx => changeTeacherRetake(tx, teacher, { ...request, requestKey: randomUUID() })))
      .rejects.toMatchObject({ code: "EXAM_RETAKE_LIMIT" });
    await enroll();
    const next = await grantConsent(input.consentId);
    await expect(at(startAt + 2_700, tx => changeTeacherRetake(tx, teacher, { ...request, requestKey: randomUUID() })))
      .rejects.toMatchObject({ status: 404 });
    expect(next.consentId).not.toBe(input.consentId);
    const newInput = { ...input, consentId: next.consentId!, startKey: randomUUID(), writerKey: randomUUID() };
    const current = await at(startAt + 2_800, tx => startExamAttempt(tx, student, assignment, newInput, true));
    await at(startAt + 2_900, tx => submitExamAttempt(tx, student, current.attempt.id, { writerKey: newInput.writerKey, leaseEpoch: 1 }));
    await expect(at(startAt + 3_000, tx => changeTeacherRetake(tx, teacher, { ...request, requestKey: randomUUID() })))
      .rejects.toMatchObject({ code: "EXAM_RETAKE_LIMIT" });
    const permission = await at(startAt + 3_001, tx => changeTeacherRetake(tx, teacher, { ...request, extraAttempts: 2, requestKey: randomUUID() }));
    expect(permission.grant?.remaining).toBe(2);
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_attempts WHERE retake_grant_id IS NOT NULL")).rows[0]!.n).toBe(1);
  });

  it("preserves cancellation after archival without shortening an early-closed embargo", async () => {
    const future = (await publish(closesAt + 2 * 3_600_000)).assignment.id;
    const earlyClosed = (await publish(closesAt + 3_600_000)).assignment.id;
    const { attempt } = await finish();
    const lease = (await at(startAt + 601, claimExamGrading))!;
    const grade = await gradeExam(await at(startAt + 601, tx => loadExamGradingInput(tx, lease)));
    await at(startAt + 602, tx => finishExamGrading(tx, lease, grade));
    await at(startAt + 1_001, tx => changeTeacherAssignment(tx, teacher, earlyClosed, action("close")));
    const atOriginal = closesAt + 3_600_000;
    expect((await at(atOriginal, tx => readExamResult(tx, student, attempt.id))).status.earliestAt).toBe(new Date(closesAt + 2 * 3_600_000).toISOString());
    await at(startAt + 1_002, tx => changeTeacherAssignment(tx, teacher, future, action("cancel")));
    expect((await at(atOriginal - 1, tx => readExamResult(tx, student, attempt.id))).status.earliestAt).toBe(new Date(atOriginal).toISOString());
    await at(startAt + 1_003, tx => changeTeacherAssignment(tx, teacher, future, action("archive")));
    await at(startAt + 1_004, tx => changeTeacherAssignment(tx, teacher, earlyClosed, action("archive")));
    expect((await at(atOriginal, tx => readExamResult(tx, student, attempt.id, true))).result?.receipt.attemptId).toBe(attempt.id);
  });

  it("withdrawal between protected reads and authorization rejects submissions and incident CSV", async () => {
    const { attempt, writer, input } = await begin();
    await at(startAt + 100, tx => reportExamIncident(tx, student, attempt.id, {
      ...writer, event: "hidden", clientEventId: randomUUID(),
    }));
    const withdraw = (tx: ExamTransaction) => changeExamConsent(tx, student, assignment, {
      action: "withdraw", classroomId: classroom, expectedConsentId: input.consentId,
    });
    await expect(readWhileChanging(tx => teacherIncidentExport(tx, teacher, assignment, 1), "LIMIT 101 OFFSET", withdraw))
      .rejects.toMatchObject({ code: "EXAM_CONSENT_CHANGED" });
    expect((await at(startAt + 3_000, tx => teacherSubmissions(tx, teacher, assignment, { page: 1, sort: "name" }))).submissions).toEqual([]);
  });

  it("rechecks practice summary after consent and enrollment change", async () => {
    await owner.query(`INSERT INTO assessment_results(id, owner_user_id, assessment_id, shared_with_classroom, is_preview, percentage, data)
      VALUES ('wire-practice',$1,'practice',true,false,80,$2) ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data`, [student, {
      ownerUserId: student, mode: "student", assessmentTitle: "Synthetic practice",
      classroomContext: { classroomId: classroom, teacherId: teacher, enrollmentId: membership, consentId: sharing },
    }]);
    expect((await at(startAt, tx => sharedPracticeSummary(tx, teacher, classroom))).summary.totalSharedCompletions).toBe(1);
    await expect(readWhileChanging(tx => sharedPracticeSummary(tx, teacher, classroom), "CROSS JOIN LATERAL", async tx => {
      await tx.query("UPDATE enrollments SET data=data #- '{consent}' WHERE classroom_id=$1 AND student_id=$2", [classroom, student]);
    })).rejects.toMatchObject({ code: "CLASSROOM_CONSENT_CHANGED" });
    await enroll();
    expect((await at(startAt, tx => sharedPracticeSummary(tx, teacher, classroom))).summary.totalSharedCompletions).toBe(0);
  });

  it("uses unchanged automatic cycles, fences expired workers, and audits at most two teacher retries", async () => {
    const { attempt } = await finish();
    let time = startAt + 1_000;
    const [first, other] = await ordered(claimExamGrading, claimExamGrading, time);
    if (first.status !== "fulfilled" || !first.value) throw new Error("Expected lease");
    expect(other).toMatchObject({ status: "fulfilled", value: null });
    const stale = first.value;
    time += 90_100;
    const expired = (await at(time, claimExamGrading))!;
    expect(expired.run).toBe(2);
    expect(await at(time, tx => finishExamGrading(tx, stale, null))).toBe("lease_lost");
    expect(await at(time, tx => finishExamGrading(tx, expired, null))).toBe("retry");
    time += 120_001;
    expect(await at(time, async tx => finishExamGrading(tx, (await claimExamGrading(tx))!, null))).toBe("needs_review");
    for (const cycle of [1, 2]) {
      const retry = { requestKey: randomUUID(), reason: "Synthetic manual review" };
      const [a,b] = await ordered(tx => retryTeacherGrading(tx, teacher, assignment, attempt.id, retry),
        tx => retryTeacherGrading(tx, teacher, assignment, attempt.id, retry), time + 1);
      expect(a).toMatchObject({ status: "fulfilled", value: { cycle } });
      expect(b).toEqual(a);
      for (const run of [1, 2, 3]) {
        time += 121_000;
        const lease = (await at(time, claimExamGrading))!;
        expect(lease.run).toBe(run);
        await at(time, tx => finishExamGrading(tx, lease, null));
      }
    }
    await expect(at(time + 1, tx => retryTeacherGrading(tx, teacher, assignment, attempt.id, {
      requestKey: randomUUID(), reason: "Another synthetic retry",
    }))).rejects.toMatchObject({ code: "EXAM_GRADING_OPERATOR_REVIEW" });
    expect((await owner.query("SELECT cycle FROM exam_grading_recoveries ORDER BY cycle")).rows).toEqual([{cycle:1},{cycle:2}]);
    expect((await owner.query("SELECT state FROM exam_attempts")).rows).toEqual([{state:"finalized"}]);
  });

  it("allows one audited operator cycle after teacher exhaustion", async () => {
    const { attempt } = await finish();
    const request = { attemptId: attempt.id, requestKey: randomUUID(), reason: "Synthetic operator review" };
    await expect(at(startAt + 1_000, tx => retryOperatorGrading(tx, teacher, request)))
      .rejects.toMatchObject({ code: "EXAM_OPERATOR_RETRY_STATE" });
    await owner.query("UPDATE exam_grading_jobs SET state='needs_review',teacher_retry_cycles=2,run_count=3 WHERE attempt_id=$1", [attempt.id]);
    const before = (await owner.query("SELECT submitted_at, submission_reason, answer_revision FROM exam_attempts WHERE id=$1", [attempt.id])).rows[0];
    const queued = await at(startAt + 2_000, tx => retryOperatorGrading(tx, teacher, request));
    expect(await at(startAt + 2_001, tx => retryOperatorGrading(tx, teacher, request))).toEqual(queued);
    await expect(at(startAt + 2_002, tx => retryOperatorGrading(tx, teacher, { ...request, requestKey: randomUUID() })))
      .rejects.toMatchObject({ code: "EXAM_OPERATOR_EXHAUSTED" });
    let now = startAt + 3_000;
    const initial = (await at(now, claimExamGrading))!;
    now += 90_100;
    const next = (await at(now, claimExamGrading))!;
    expect(await at(now, tx => finishExamGrading(tx, initial, null))).toBe("lease_lost");
    expect(await at(now, tx => finishExamGrading(tx, next, null))).toBe("retry");
    now += 121_000;
    expect(await at(now, async tx => finishExamGrading(tx, (await claimExamGrading(tx))!, null))).toBe("needs_review");
    expect((await owner.query("SELECT submitted_at, submission_reason, answer_revision FROM exam_attempts WHERE id=$1", [attempt.id])).rows[0]).toEqual(before);
    expect((await owner.query("SELECT operator_id,reason FROM exam_operator_recoveries WHERE attempt_id=$1", [attempt.id])).rows)
      .toEqual([{ operator_id: teacher, reason: request.reason }]);
  });

  it("uses the restricted worker for finalization, grading and projection", async () => {
    const db = new PostgresDatabaseAdapter(ownerGuard(process.env.UNITEST_EXAM_WIRE_WORKER_URL, "exam_worker"), 2);
    try {
      const { attempt } = await begin();
      const workAt = <T>(time: number, action: (tx: ExamTransaction) => Promise<T>) =>
        db.withExamStudentTransaction(async tx => {
          await tx.query("SET LOCAL search_path = fixture_clock, pg_catalog, public");
          await tx.query("SELECT set_config('unitest.fixture_time', $1, true)", [new Date(time).toISOString()]);
          return action(tx);
        });
      const cutoff = startAt + 121_000;
      expect(await workAt(cutoff, tx => reconcileDueExams(tx))).toBe(1);
      const lease = (await workAt(cutoff, claimExamGrading))!;
      const input = await workAt(cutoff, tx => loadExamGradingInput(tx, lease));
      const grade = await gradeExam(input);
      expect(await workAt(cutoff, tx => finishExamGrading(tx, lease, grade))).toBe("graded");
      const release = closesAt + 1_000;
      await at(release, tx => readExamResult(tx, student, attempt.id, true));
      expect(await workAt(release, tx => projectReleasedExams(tx))).toBe(1);
      expect(await workAt(release, tx => projectReleasedExams(tx))).toBe(0);
      await expect(workAt(release, tx => tx.query("SELECT * FROM auth_sessions LIMIT 1"))).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it("enforces hosted admission atomically and grades written receipts once despite duplicate requests", async () => {
    const cap = { admissionOpen: true, maxActive: 1 };
    const secondStudent = "fixture-second-admission";
    await owner.query(`INSERT INTO users(uid,email,role,email_verified,data)
      VALUES ($1,'admission-second@example.test','student',true,'{}') ON CONFLICT (uid) DO NOTHING`, [secondStudent]);
    await owner.query(`INSERT INTO enrollments (classroom_id,student_id,data)
      SELECT classroom_id,$2,data || jsonb_build_object('studentId',$2::text,'id',$3::text,'studentEmail','admission-second@example.test')
      FROM enrollments WHERE classroom_id=$1 AND student_id=$4
      ON CONFLICT (classroom_id,student_id) DO UPDATE SET data=EXCLUDED.data`, [classroom, secondStudent, randomUUID(), student]);
    const firstInput = await fresh();
    const secondConsent = await at(startAt, tx => changeExamConsent(tx, secondStudent, assignment, {
      action: "grant", classroomId: classroom, consentVersion: 1, rulesVersion: 1, expectedConsentId: null,
      acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true,
    }));
    const secondInput = { ...firstInput, consentId: secondConsent.consentId!, startKey: randomUUID(), writerKey: randomUUID() };
    const [first, second] = await ordered(
      tx => startExamAttempt(tx, student, assignment, firstInput, true, cap),
      tx => startExamAttempt(tx, secondStudent, assignment, secondInput, true, cap),
    );
    expect(first.status).toBe("fulfilled");
    expect(second).toMatchObject({ status: "rejected", reason: { code: "EXAM_CAPACITY" } });
    if (first.status !== "fulfilled") throw first.reason;
    const attempt = first.value.attempt;
    const closed = { ...cap, admissionOpen: false };
    expect((await at(startAt + 1_001, tx => startExamAttempt(tx, student, assignment, firstInput, true, closed))).replayed).toBe(true);
    await expect(at(startAt + 1_001, tx => startExamAttempt(tx, secondStudent, assignment, secondInput, true, closed)))
      .rejects.toMatchObject({ code: "EXAM_ADMISSION_CLOSED" });
    const writer = { leaseEpoch: 1, writerKey: firstInput.writerKey };
    await at(startAt + 1_005, tx => saveExamAnswer(tx, student, attempt.id, {
      ...writer, questionId: "written-0", expectedRevision: 0, answer: { kind: "text", text: "Synthetic written response." },
    }));
    await at(startAt + 1_010, tx => submitExamAttempt(tx, student, attempt.id, writer));
    const secondStart = await at(startAt + 1_020, tx => startExamAttempt(tx, secondStudent, assignment, secondInput, true, cap));
    expect(secondStart.replayed).toBe(false);
    const db = new PostgresDatabaseAdapter(ownerGuard(process.env.UNITEST_EXAM_WIRE_WORKER_URL, "exam_worker"), 2);
    const now = startAt + 121_021;
    const worker = { withExamStudentTransaction: <T>(action: (tx: ExamTransaction) => Promise<T>) =>
      db.withExamStudentTransaction(async tx => {
        await tx.query("SET LOCAL search_path = fixture_clock, pg_catalog, public");
        await tx.query("SELECT set_config('unitest.fixture_time', $1, true)", [new Date(now).toISOString()]);
        return action(tx);
      }) };
    vi.mocked(generateStructuredWithRetry).mockClear();
    try {
      await runHostedExamTick(worker, { assignmentId: assignment }, false);
      expect((await owner.query("SELECT state,run_count FROM exam_grading_jobs ORDER BY attempt_id")).rows)
        .toEqual([{ state: "queued", run_count: 0 }, { state: "queued", run_count: 0 }]);
      expect(generateStructuredWithRetry).not.toHaveBeenCalled();
      vi.mocked(generateStructuredWithRetry).mockResolvedValueOnce({ data: { evaluations: [{
        questionId: "written-0", marksAwarded: 1, correctness: "partial", explanation: "Synthetic rubric",
        recommendedRevision: "Practice", constructiveFeedback: "Synthetic feedback",
      }] } } as Awaited<ReturnType<typeof generateStructuredWithRetry>>);
      const scope = { attemptId: attempt.id };
      await Promise.all([runHostedExamTick(worker, scope, true), runHostedExamTick(worker, scope, true)]);
      expect((await owner.query("SELECT attempt_id,grading_payload->>'method' AS method FROM exam_results")).rows)
        .toEqual([{ attempt_id: attempt.id, method: "rubric" }]);
      expect(generateStructuredWithRetry).toHaveBeenCalledTimes(1);
      await runHostedExamTick(worker, { assignmentId: assignment }, true);
      expect((await owner.query("SELECT count(*)::int AS n FROM exam_results")).rows[0]?.n).toBe(2);
      expect((await owner.query("SELECT count(*)::int AS n FROM exam_results WHERE released_at IS NOT NULL")).rows[0]?.n).toBe(0);
      expect(generateStructuredWithRetry).toHaveBeenCalledTimes(1);
    } finally {
      await db.close();
    }
  });

  it("recovers start, submission, grade and retake consumption after lost COMMIT acknowledgements", async () => {
    async function loseAck<T>(time: number, write: (tx: ExamTransaction) => Promise<T>) {
      await expect(at(time, async tx => {
        await write(tx);
        await tx.query("SELECT 'unitest-fixture-commit-drop'");
      })).rejects.toThrow();
    }
    const start = await fresh();
    await loseAck(startAt, tx => startExamAttempt(tx, student, assignment, start, true));
    const committedStart = (await owner.query("SELECT id FROM exam_attempts WHERE start_key=$1", [start.startKey])).rows[0]?.id;
    expect(committedStart).toBeTypeOf("string");
    const first = (await at(startAt + 100, tx => startExamAttempt(tx, student, assignment, start, true))).attempt;
    expect(first.id).toBe(committedStart);
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_attempts WHERE start_key=$1", [start.startKey])).rows[0]?.n).toBe(1);
    const writer = { writerKey: start.writerKey, leaseEpoch: 1 };
    await loseAck(startAt + 1_000, tx => submitExamAttempt(tx, student, first.id, writer));
    const committedReceipt = (await owner.query("SELECT submitted_at FROM exam_attempts WHERE id=$1", [first.id])).rows[0]?.submitted_at;
    expect(committedReceipt).toBeTruthy();
    const receipt = await at(startAt + 1_100, tx => submitExamAttempt(tx, student, first.id, writer));
    expect(receipt.attemptId).toBe(first.id);
    expect(Date.parse(receipt.submittedAt)).toBe(+new Date(committedReceipt));
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_grading_jobs WHERE attempt_id=$1", [first.id])).rows[0]?.n).toBe(1);
    const lease = (await at(startAt + 1_200, claimExamGrading))!;
    const input = await at(startAt + 1_200, tx => loadExamGradingInput(tx, lease));
    const grade = await gradeExam(input);
    await loseAck(startAt + 1_300, tx => finishExamGrading(tx, lease, grade));
    expect(await at(startAt + 1_400, tx => finishExamGrading(tx, lease, grade))).toBe("lease_lost");
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_results WHERE attempt_id=$1", [first.id])).rows[0]?.n).toBe(1);
    const request = await retakeRequest();
    const grant = (await at(startAt + 1_500, tx => changeTeacherRetake(tx, teacher, request))).grant!;
    const retake = { ...start, startKey: randomUUID(), writerKey: randomUUID(), retakeGrantId: grant.id };
    await loseAck(startAt + 1_600, tx => startExamAttempt(tx, student, assignment, retake, true));
    const committedRetake = (await owner.query("SELECT id FROM exam_attempts WHERE retake_grant_id=$1", [grant.id])).rows[0]?.id;
    expect(committedRetake).toBeTypeOf("string");
    const next = (await at(startAt + 1_700, tx => startExamAttempt(tx, student, assignment, retake, true))).attempt;
    expect(next.id).not.toBe(first.id);
    expect(next.id).toBe(committedRetake);
    expect((await owner.query("SELECT remaining_attempts FROM exam_retake_grants WHERE id=$1", [grant.id])).rows[0]?.remaining_attempts).toBe(0);
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_attempts WHERE retake_grant_id=$1", [grant.id])).rows[0]?.n).toBe(1);
  });

  it("applies restricted runtime grants and protects finalized attachment and answer data", async () => {
    const { attempt, writer } = await begin();
    const file = { mimeType: "image/png" as const, base64Data: SYNTHETIC_PNG };
    for (const sql of ["CREATE TABLE public.wire_must_not_exist(id int)", "SET ROLE exam_owner",
      "DELETE FROM classroom_assignments", "UPDATE exam_assignment_actions SET action='close'",
      "UPDATE exam_incident_reviews SET outcome='pending'", "UPDATE exam_paper_snapshots SET max_marks=999",
      "UPDATE exam_grading_recoveries SET reason='changed'"]) {
      await expectPgRejection(startAt, tx => tx.query(sql), "42501");
    }
    const [put, replay] = await ordered(tx => changeExamAttachment(tx, student, attempt.id, {
      ...writer, file, expectedRevision: 0, questionId: "written-0",
    }), tx => changeExamAttachment(tx, student, attempt.id, { ...writer, file, expectedRevision: 0, questionId: "written-0" }));
    expect(replay).toEqual(put);
    for (let i = 1; i < 5; i++) {
      await at(startAt + 1_200, tx => changeExamAttachment(tx, student, attempt.id, {
        ...writer, file, expectedRevision: i, questionId: `written-${i}`,
      }));
    }
    await expect(at(startAt + 1_300, tx => changeExamAttachment(tx, student, attempt.id, {
      ...writer, file, expectedRevision: 5, questionId: "written-5",
    }))).rejects.toMatchObject({ code: "EXAM_ATTACHMENT_QUOTA" });
    await at(startAt + 1_400, tx => submitExamAttempt(tx, student, attempt.id, writer));
    for (const sql of ["UPDATE exam_answers SET revision=revision+1 WHERE attempt_id=$1",
      "UPDATE exam_answer_attachments SET mime_type='image/jpeg' WHERE attempt_id=$1",
      "DELETE FROM exam_answer_attachments WHERE attempt_id=$1"]) {
      await expectPgRejection(startAt + 1_500, tx => tx.query(sql, [attempt.id]), "55000");
    }
    await expect(at(startAt + 1_500, tx => teacherExamAttachment(tx, teacher, assignment, attempt.id, "written-0")))
      .rejects.toMatchObject({ status: 404 });
  });

  it("quarantines malformed released projections and commits a good adjacent result once", async () => {
    const { attempt } = await finish();
    const lease = (await at(startAt + 600, claimExamGrading))!;
    const grade = await gradeExam(await at(startAt + 601, tx => loadExamGradingInput(tx, lease)));
    await at(startAt + 602, tx => finishExamGrading(tx, lease, grade));
    await at(closesAt, tx => readExamResult(tx, student, attempt.id, true));
    await owner.query("UPDATE exam_results SET grading_payload='{}' WHERE attempt_id=$1", [attempt.id]);
    const nextAssignment = (await owner.query(`INSERT INTO classroom_assignments
      (id, snapshot_id, teacher_id, publication_key, publication_hash, title, description, instructions,
       published_at, available_at, closes_at, duration_seconds, max_attempts, state)
      SELECT $1,snapshot_id,teacher_id,$2,publication_hash,title,description,instructions,published_at,available_at,closes_at,duration_seconds,max_attempts,state
      FROM classroom_assignments WHERE id=$3 RETURNING id`, [randomUUID(), randomUUID(), assignment])).rows[0]!.id;
    await owner.query("INSERT INTO classroom_assignment_targets(assignment_id,classroom_id,teacher_id) VALUES ($1,$2,$3)",
      [nextAssignment, classroom, teacher]);
    const participation = randomUUID(), consent = randomUUID(), next = randomUUID();
    await owner.query("INSERT INTO exam_participations(id,assignment_id,classroom_id,student_id) VALUES ($1,$2,$3,$4)",
      [participation, nextAssignment, classroom, student]);
    await owner.query(`INSERT INTO exam_participation_consents
      (id,participation_id,classroom_id,enrollment_instance_id,classroom_consent_id,exam_consent_policy_version,rules_policy_version,acknowledged_at)
      VALUES ($1,$2,$3,$4,$5,1,1,$6)`, [consent, participation, classroom, membership, sharing, new Date(startAt)]);
    await owner.query(`INSERT INTO exam_attempts
      (id,participation_id,assignment_id,student_id,snapshot_id,consent_id,attempt_number,state,started_at,deadline_at,submitted_at,submission_reason,last_seen_at,start_key,writer_token_hash)
      SELECT $1,$2,a.id,$3,a.snapshot_id,$4,1,'finalized',$5,$6,$5,'normal',$5,$7,$8
      FROM classroom_assignments a WHERE id=$9`,
      [next, participation, student, consent, new Date(startAt), new Date(startAt+600), randomUUID(), "a".repeat(64), nextAssignment]);
    await owner.query("INSERT INTO exam_results(attempt_id,schema_version,grading_payload,graded_at,released_at) VALUES ($1,1,$2,$3,$4)",
      [next, grade, new Date(startAt+700), new Date(closesAt+1)]);
    const counts = await Promise.all([at(closesAt + 2, projectReleasedExams), session(1, closesAt + 2, projectReleasedExams)]);
    expect(counts.reduce((total, n) => total + n, 0)).toBe(1);
    expect((await owner.query("SELECT attempt_id FROM exam_learning_projections")).rows).toEqual([{ attempt_id: next }]);
    expect((await owner.query("SELECT attempt_id FROM exam_results WHERE projection_failed_at IS NOT NULL")).rows).toEqual([{ attempt_id: attempt.id }]);
  });

  it("blocks a grant after cancellation, archival and result sealing", async () => {
    const unstarted = (await publish()).assignment.id;
    const { attempt } = await finish();
    const request = await retakeRequest();
    const cancelledRequest = { ...request, assignmentId: unstarted };
    const [, cancelled] = await ordered(tx => changeTeacherAssignment(tx, teacher, unstarted, action("cancel")),
      tx => changeTeacherRetake(tx, teacher, cancelledRequest));
    status(cancelled, "EXAM_PAPER_SEALED");
    const [, archived] = await ordered(tx => changeTeacherAssignment(tx, teacher, unstarted, action("archive")),
      tx => changeTeacherRetake(tx, teacher, cancelledRequest), startAt + 1_001);
    status(archived, "EXAM_PAPER_SEALED");
    const lease = (await at(startAt + 600, claimExamGrading))!;
    const grade = await gradeExam(await at(startAt + 601, tx => loadExamGradingInput(tx, lease)));
    await at(startAt + 602, tx => finishExamGrading(tx, lease, grade));
    const [released, grant] = await ordered(tx => readExamResult(tx, student, attempt.id, true),
      tx => changeTeacherRetake(tx, teacher, request), closesAt);
    expect(released).toMatchObject({ status: "fulfilled", value: { status: { release: "released" } } });
    status(grant, "EXAM_PAPER_SEALED");
  });

  it("rejects a grant competing with an exam consent withdrawal", async () => {
    const { input } = await finish();
    const request = await retakeRequest();
    const [, grant] = await ordered(tx => changeExamConsent(tx, student, assignment, {
      action: "withdraw", classroomId: classroom, expectedConsentId: input.consentId,
    }), tx => changeTeacherRetake(tx, teacher, request));
    expect(grant).toMatchObject({ status: "rejected", reason: { status: 404 } });
  });

  it("keeps an expiry receipt authoritative over a competing incident and save", async () => {
    const { attempt, writer } = await begin();
    const deadline = Date.parse(attempt.deadlineAt);
    await owner.query("UPDATE exam_attempts SET last_seen_at=$2 WHERE id=$1", [attempt.id, new Date(deadline - 10_000)]);
    const [, incident] = await ordered(tx => reconcileDueExams(tx), tx => reportExamIncident(tx, student, attempt.id, {
      ...writer, event: "hidden", clientEventId: randomUUID(),
    }), deadline);
    expect(incident).toMatchObject({ status: "fulfilled", value: { reason: "deadline" } });
    await expect(at(deadline + 1, tx => saveExamAnswer(tx, student, attempt.id, {
      ...writer, expectedRevision: 0, questionId: "mcq", answer: { kind: "option", optionId: "option-1" },
    }))).rejects.toMatchObject({ code: "EXAM_ATTEMPT_CLOSED" });
  });

  it("fences a worker that completed mocked provider work before crashing and replays a committed result safely", async () => {
    const { attempt, writer, input } = await begin();
    await at(startAt + 50, tx => changeExamAttachment(tx, student, attempt.id, {
      ...writer, expectedRevision: 0, questionId: "written-0",
      file: { mimeType: "image/png", base64Data: SYNTHETIC_PNG },
    }));
    await at(startAt + 100, tx => submitExamAttempt(tx, student, attempt.id, writer));
    vi.mocked(generateStructuredWithRetry).mockResolvedValue({ data: { evaluations: [{
      questionId: "written-0", marksAwarded: 1, correctness: "partial", explanation: "Synthetic rubric",
      recommendedRevision: "Practice", constructiveFeedback: "Synthetic feedback",
    }] } } as Awaited<ReturnType<typeof generateStructuredWithRetry>>);
    const first = (await at(startAt + 1_000, claimExamGrading))!;
    const grade = await gradeExam(await at(startAt + 1_001, tx => loadExamGradingInput(tx, first)));
    expect(grade.method).toBe("rubric");
    const second = (await session(1, startAt + 91_001, claimExamGrading))!;
    expect(await at(startAt + 91_002, tx => finishExamGrading(tx, first, grade))).toBe("lease_lost");
    await expect(session(1, startAt + 91_002, async tx => {
      await finishExamGrading(tx, second, grade);
      throw new Error("Synthetic crash before commit");
    })).rejects.toThrow("The database is temporarily unavailable.");
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_results")).rows[0]!.n).toBe(0);
    expect(await session(1, startAt + 91_003, tx => finishExamGrading(tx, second, grade))).toBe("graded");
    expect(await at(startAt + 91_004, tx => finishExamGrading(tx, second, grade))).toBe("lease_lost");
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_results")).rows[0]!.n).toBe(1);
    expect((await at(startAt + 91_005, tx => readExamResult(tx, student, attempt.id, true))).result).toBeUndefined();
    await expect(at(startAt + 91_006, tx => teacherExamAttachment(tx, "wrong-teacher", assignment, attempt.id, "written-0")))
      .rejects.toMatchObject({ status: 404 });
    await expect(readWhileChanging(tx => teacherExamAttachment(tx, teacher, assignment, attempt.id, "written-0"),
      "encode(f.content", tx => changeExamConsent(tx, student, assignment, {
        action: "withdraw", classroomId: classroom, expectedConsentId: input.consentId,
      }))).rejects.toMatchObject({ code: "EXAM_CONSENT_CHANGED" });
  });

  it("serializes the 6 MiB quota across independent upload and finalization transactions", async () => {
    const { attempt, writer } = await begin();
    const source = Buffer.from(SYNTHETIC_PNG, "base64");
    const chunkData = Buffer.alloc(2 * 1024 * 1024 - source.length - 12, 65);
    chunkData[1] = 0;
    const chunk = Buffer.alloc(chunkData.length + 12);
    chunk.writeUInt32BE(chunkData.length, 0);
    chunk.write("tEXt", 4, "ascii");
    chunkData.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    const expanded = Buffer.concat([source.subarray(0, -12), chunk, source.subarray(-12)]);
    const file = { mimeType: "image/png" as const, base64Data: expanded.toString("base64") };
    const upload = (tx: ExamTransaction, i: number, revision: number) => changeExamAttachment(tx, student, attempt.id, {
      ...writer, file, expectedRevision: revision, questionId: `written-${i}`,
    });
    await at(startAt + 100, tx => upload(tx, 0, 0));
    await at(startAt + 200, tx => upload(tx, 1, 1));
    const [put, stale] = await ordered(tx => upload(tx, 2, 2), tx => upload(tx, 3, 2));
    expect(put).toMatchObject({ status: "fulfilled", value: { revision: 3 } });
    status(stale, "EXAM_ANSWER_STALE");
    await expect(at(startAt + 1_100, tx => upload(tx, 3, 3))).rejects.toMatchObject({ code: "EXAM_ATTACHMENT_QUOTA" });
    const replacement = { mimeType: "image/png" as const, base64Data: SYNTHETIC_PNG };
    const replace = (tx: ExamTransaction) => changeExamAttachment(tx, student, attempt.id, {
      ...writer, file: replacement, expectedRevision: 3, questionId: "written-2",
    });
    await at(startAt + 1_200, replace);
    await at(startAt + 1_250, tx => changeExamAttachment(tx, student, attempt.id, {
      ...writer, file: null, expectedRevision: 4, questionId: "written-2",
    }));
    const [, after] = await ordered(tx => submitExamAttempt(tx, student, attempt.id, writer),
      tx => upload(tx, 3, 5), startAt + 1_300);
    status(after, "EXAM_ATTEMPT_CLOSED");
    expect((await owner.query("SELECT sum(octet_length(content))::int AS bytes FROM exam_answer_attachments")).rows[0]!.bytes).toBe(4 * 1024 * 1024);
  });
  it("releases expired reserve and orders retake consumption against closure", async () => {
    const { input } = await finish();
    const request = await retakeRequest(3);
    await at(startAt + 600, tx => changeTeacherRetake(tx, teacher, {
      ...request, expiresAt: new Date(startAt + 1_100).toISOString(),
    }));
    const renewed = await at(startAt + 1_101, tx => changeTeacherRetake(tx, teacher, {
      ...request, requestKey: randomUUID(),
    }));
    const grant = renewed.grant!.id;
    const retake = { ...input, startKey: randomUUID(), retakeGrantId: grant };
    const [, blocked] = await ordered(tx => changeTeacherAssignment(tx, teacher, assignment, action("close")),
      tx => startExamAttempt(tx, student, assignment, retake, true), startAt + 1_102);
    status(blocked, "EXAM_WINDOW_CLOSED");
    const state = (await owner.query("SELECT revoked_at,remaining_attempts FROM exam_retake_grants WHERE id=$1", [grant])).rows[0];
    expect(state?.revoked_at).not.toBeNull();
    expect(state?.remaining_attempts).toBe(3);
  });

  it("returns one retake for duplicate starts using the same grant", async () => {
    const { input } = await finish();
    const request = await retakeRequest();
    const permission = (await at(startAt + 750, tx => changeTeacherRetake(tx, teacher, request))).grant!;
    const retake = { ...input, startKey: randomUUID(), retakeGrantId: permission.id };
    const start = (tx: ExamTransaction) => startExamAttempt(tx, student, assignment, retake, true);
    const [a,b] = await ordered(start, start, startAt + 800);
    if (a.status !== "fulfilled" || b.status !== "fulfilled") throw new Error("Expected matching retake acknowledgements");
    expect(b.value.attempt.id).toBe(a.value.attempt.id);
    expect((await owner.query("SELECT remaining_attempts FROM exam_retake_grants WHERE id=$1", [permission.id])).rows[0]).toEqual({ remaining_attempts: 0 });
  });
  it("bounds a contested group lock and retries cleanly after rollback", async () => {
    const holder = await owner.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM exam_disclosure_groups FOR UPDATE");
      await expectPgRejection(startAt + 100, tx => changeTeacherAssignment(tx, teacher, assignment, action("close")), "55P03");
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_assignment_actions")).rows[0]!.n).toBe(0);
    expect(await session(1, startAt + 101, tx => changeTeacherAssignment(tx, teacher, assignment, action("close"))))
      .toMatchObject({ state: "closed" });
  });
  it("permits one device to start when different keys compete in independent sessions", async () => {
    const input = await fresh();
    const [winner, loser] = await ordered(tx => startExamAttempt(tx, student, assignment, input, true),
      tx => startExamAttempt(tx, student, assignment, { ...input, startKey: randomUUID(), writerKey: randomUUID() }, true));
    expect(winner.status).toBe("fulfilled");
    status(loser, "EXAM_ATTEMPTS_EXHAUSTED");
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_attempts WHERE state <> 'finalized'")).rows[0]!.n).toBe(1);
  });

  it("returns the same receipt when a committed incident wins against normal submit", async () => {
    const { attempt, writer } = await begin();
    const [incident, normal] = await ordered(tx => reportExamIncident(tx, student, attempt.id, {
      ...writer, event: "hidden", clientEventId: randomUUID(),
    }), tx => submitExamAttempt(tx, student, attempt.id, writer));
    expect(incident).toMatchObject({ status: "fulfilled", value: { reason: "integrity" } });
    expect(normal).toEqual(incident);
    expect((await owner.query("SELECT count(*)::int AS n FROM exam_grading_jobs")).rows[0]!.n).toBe(1);
  });

  it("rejects a save waiting behind deadline finalization", async () => {
    const { attempt, writer } = await begin();
    const deadline = Date.parse(attempt.deadlineAt);
    await owner.query("UPDATE exam_attempts SET last_seen_at=$2 WHERE id=$1", [attempt.id, new Date(deadline - 10_000)]);
    const [finalized, save] = await ordered(tx => reconcileDueExams(tx), tx => saveExamAnswer(tx, student, attempt.id, {
      ...writer, questionId: "mcq", expectedRevision: 0, answer: { kind: "option", optionId: "option-1" },
    }), deadline);
    expect(finalized).toMatchObject({ status: "fulfilled", value: 1 });
    status(save, "EXAM_ATTEMPT_CLOSED");
    expect((await owner.query("SELECT submission_reason,answer_revision FROM exam_attempts")).rows).toEqual([
      { submission_reason: "deadline", answer_revision: "0" },
    ]);
  });

  it("lets a delivered incident win over an independently waiting recovery", async () => {
    const { attempt, writer } = await begin();
    const [incident, recovery] = await ordered(tx => reportExamIncident(tx, student, attempt.id, {
      ...writer, event: "hidden", clientEventId: randomUUID(),
    }), tx => recoverExam(tx, student, attempt.id, { expectedEpoch: 1, writerKey: randomUUID() }), startAt + 46_000);
    expect(incident).toMatchObject({ status: "fulfilled", value: { reason: "integrity" } });
    status(recovery, "EXAM_ATTEMPT_CLOSED");
    expect((await owner.query("SELECT recovery_count FROM exam_attempts")).rows[0]!.recovery_count).toBe(0);
  });

  it("blocks protected pages when the enrollment instance changes mid-read", async () => {
    const { attempt } = await finish();
    expect((await at(startAt + 1_500, tx => teacherSubmissions(tx, teacher, assignment, {
      page: 1, sort: "name",
    }))).submissions[0]?.attemptId).toBe(attempt.id);
    await expect(readWhileChanging(tx => teacherSubmissions(tx, teacher, assignment, { page: 1, sort: "name" }),
      "SELECT * FROM ranked", async tx => {
        await tx.query(`UPDATE enrollments SET data=jsonb_set(data,'{id}',to_jsonb($3::text))
          WHERE classroom_id=$1 AND student_id=$2`, [classroom, student, randomUUID()]);
      })).rejects.toMatchObject({ code: "EXAM_CONSENT_CHANGED" });
    expect((await at(startAt + 3_000, tx => teacherSubmissions(tx, teacher, assignment, { page: 1, sort: "name" }))).submissions).toEqual([]);
  });
  it("uses a unique consent-scoped cursor for tied student names", async () => {
    const firstConsent = await fresh();
    const other = "wire-cursor-student";
    await owner.query(`INSERT INTO users(uid,email,role,email_verified,data)
      VALUES ($1,'wire-cursor@example.test','student',true,'{}') ON CONFLICT (uid) DO NOTHING`, [other]);
    await owner.query(`INSERT INTO enrollments(classroom_id,student_id,data)
      SELECT classroom_id,$3,jsonb_set(jsonb_set(jsonb_set(data,'{id}',to_jsonb($4::text)),'{studentId}',to_jsonb($3::text)),
        '{consent,id}',to_jsonb($5::text)) FROM enrollments WHERE classroom_id=$1 AND student_id=$2
      ON CONFLICT (classroom_id,student_id) DO UPDATE SET data=EXCLUDED.data`,
      [classroom, student, other, randomUUID(), randomUUID()]);
    const otherConsent = await at(startAt, tx => changeExamConsent(tx, other, assignment, {
      action: "grant", classroomId: classroom, consentVersion: 1, rulesVersion: 1, expectedConsentId: null,
      acknowledgeSharing: true, acknowledgeMonitoringAndDelay: true,
    }));
    const next = (after?: string) => at(startAt + 1_000, tx =>
      teacherSubmissions(tx, teacher, assignment, { page: 1, sort: "name", after }, 1));
    const first = await next();
    expect(first.submissions).toHaveLength(1);
    expect(first.nextCursor).toBe(first.submissions[0]?.id);
    const second = await next(first.nextCursor!);
    expect(second.submissions).toHaveLength(1);
    expect(second.submissions[0]?.id).not.toBe(first.submissions[0]?.id);
    expect(second.submissions[0]?.name).toBe(first.submissions[0]?.name);
    expect(second.nextCursor).toBeNull();
    const ids = (await owner.query("SELECT student_id FROM exam_participations WHERE id=$1", [second.submissions[0]!.id])).rows;
    const revoked = ids[0]!.student_id === student ? firstConsent.consentId : otherConsent.consentId!;
    await session(1, startAt + 1_001, tx => changeExamConsent(tx, ids[0]!.student_id, assignment, {
      action: "withdraw", classroomId: classroom, expectedConsentId: revoked,
    }));
    expect((await next(first.nextCursor!)).submissions).toEqual([]);
    await owner.query("DELETE FROM enrollments WHERE student_id=$1 AND classroom_id=$2", [other, classroom]);
  });});
