import { describe, expect, it, vi } from "vitest";
import { teacherDownload, teacherParams } from "@/lib/exams/teacher-api";
import { teacherCsv } from "@/lib/exams/teacher-csv";
import { assignmentQuery, type TeacherSubmission } from "@/lib/exams/teacher-contracts";
import { computeTeacherStats } from "@/lib/exams/teacher-dashboard-store";

const time = "2026-01-01T10:00:00.000Z";
const end = "2026-01-01T10:02:00.000Z";

function participant(index: number): TeacherSubmission {
  const scored = index < 5, active = index === 0, started = index < 6;
  return {
    id: `student-${index}`, name: "Synthetic student", classroom: "Fixture room", classroomId: "fixture-room",
    status: active ? "in_progress" : started ? "normal" : "not_started", attemptId: started ? `attempt-${index}` : null,
    attemptNumber: active ? 3 : started ? 1 : null, startedAt: started ? time : null,
    submittedAt: active || !started ? null : end, reason: active || !started ? null : "normal",
    savedCount: null, grading: scored && !active ? "graded" : null, release: scored && !active ? "locked" : null,
    score: scored ? { awarded: index + 1, possible: 5 } : null, integrity: false, retakes: active ? 1 : 0,
  };
}

type Attempt = Parameters<typeof computeTeacherStats>[1][number];
function grade(index: number, attemptNumber = 1, awarded = index + 1): Attempt {
  return {
    id: `attempt-${index}-${attemptNumber}`, participation_id: `student-${index}`, attempt_number: attemptNumber,
    started_at: time, submitted_at: end, submission_reason: "normal", retake: attemptNumber > 1,
    graded: true, event_type: "hidden", interruption_count: 1,
    questions: [{ id: "question", number: 1, awarded, possible: 5 }],
  };
}

describe("teacher examination dashboard contracts", () => {
  it("uses distinct authorized participants, latest eligible grades and earned over possible question totals", () => {
    const students = Array.from({ length: 7 }, (_, index) => participant(index));
    const attempts = Array.from({ length: 5 }, (_, index) => grade(index));
    attempts.push(grade(0, 2), { ...grade(0, 3, 5), graded: false, submitted_at: null, submission_reason: null,
      event_type: null, interruption_count: 0 }, { ...grade(5), graded: false, questions: null, event_type: null, interruption_count: 0 });
    expect(computeTeacherStats(students, attempts)).toMatchObject({
      participants: 7, participationRate: 85.71, completionRate: 85.71, gradedAttempts: 6, scoredStudents: 5,
      counts: { in_progress: 1, normal: 5, not_started: 1 }, progress: { outstandingGrants: 1 },
      scores: { average: 60, median: 60, lowest: 20, highest: 100, distribution: [0, 1, 1, 1, 2] },
      completionTime: { seconds: 120, samples: 6 }, questions: [{ percent: 60, students: 5 }],
      incidents: { hidden: 6 }, interruptions: 6, retakeAttempts: null,
    });
  });

  it("suppresses metrics with too few distinct contributors", () => {
    const students = Array.from({ length: 6 }, (_, index) => ({ ...participant(index), score: null }));
    const repeated = Array.from({ length: 6 }, (_, index) => grade(0, index + 1));
    expect(computeTeacherStats(students, repeated)).toMatchObject({
      scores: null, gradedAttempts: null, scoredStudents: null, completionTime: null,
      questions: [{ percent: null, students: null }], incidents: null, interruptions: null, retakeAttempts: null,
    });
  });

  it("neutralizes spreadsheet formulas and sends private download headers", async () => {
    const csv = teacherCsv([["name", "score"], ["  =HYPERLINK(\"synthetic\")", 5], ["\tplain", null],
      ["+12", "-5"], ["@name", "a,b"], ["plain", 'Quote " and comma,']]);
    expect(csv).toBe('"name","score"\r\n"\'  =HYPERLINK(""synthetic"")","5"\r\n"\'\tplain",""\r\n"\'+12","\'-5"\r\n"\'@name","a,b"\r\n"plain","Quote "" and comma,"\r\n');
    const response = teacherDownload(csv, "text/csv; charset=utf-8", "exam-scores.csv", 2);
    expect(response.headers.get("cache-control")).toBe("private, no-store, no-transform");
    expect(response.headers.get("vercel-cdn-cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="exam-scores.csv"');
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("x-next-page")).toBe("2");
    expect(await response.text()).toBe(csv);
  });

  it("rejects out-of-range, duplicate and unrecognized filters", () => {
    expect(assignmentQuery.safeParse({ page: "101" }).success).toBe(false);
    expect(assignmentQuery.safeParse({ teacher: "different-owner" }).success).toBe(false);
    expect(() => teacherParams(new Request("http://127.0.0.1/?page=1&page=2"))).toThrow();
  });

  it("hard-disables dashboard, attempt details, exports and mutations on hosted builds", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("UNITEST_LOCAL_EXAM_PUBLICATION", "1");
    try {
      const rows = await import("@/app/api/exams/teacher/route");
      const assignment = await import("@/app/api/exams/teacher/[id]/route");
      const attempt = await import("@/app/api/exams/teacher/[id]/attempts/[attemptId]/route");
      const retry = await import("@/app/api/exams/teacher/[id]/attempts/[attemptId]/retry-grading/route");
      const params = { params: Promise.resolve({ id: "fixture", attemptId: "fixture" }) };
      const request = new Request("http://127.0.0.1/api/exams/teacher/fixture?view=scores");
      for (const result of await Promise.all([
        rows.GET(request), assignment.GET(request, params), assignment.POST(request, params),
        attempt.GET(request, params), attempt.POST(request, params), retry.POST(request, params),
      ])) {
        expect(result.status).toBe(404);
        expect(result.headers.get("cache-control")).toContain("private, no-store");
      }
    } finally { vi.unstubAllEnvs(); }
  });
});
