import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  signSessionCookieValue,
  verifyPasswordScrypt,
  verifySessionCookieValue,
} from "@/lib/auth/crypto";
import {
  approveTeacherAccount,
  authenticateUserLogin,
  completePasswordReset,
  initiatePasswordReset,
  registerUserAccount,
  resolveUserFromCookieValue,
  updateSafeUserProfile,
  verifyEmailOwnership,
} from "@/lib/auth/service";
import {
  disableTestEmailCapture,
  enableTestEmailCapture,
  getCapturedTestEmails,
} from "@/lib/email/service";
import {
  createClassroomForTeacher,
  getAuthorizedClassroomAnalytics,
  joinClassroomWithCode,
  leaveClassroomEnrollment,
} from "@/lib/classrooms/service";
import {
  DatabaseConfigError,
  getDatabaseAdapter,
  resetDatabaseAdapterCacheForTests,
} from "@/lib/db/adapter";
import { normalizeLatexDelimiters } from "@/components/tutor/MarkdownRenderer";
import { workspaceRepository } from "@/lib/storage/repository";
import type { Assessment, AssessmentResult } from "@/lib/schemas";

const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), "unitest-m3-test-"));
const testDbFile = path.join(tmpDbDir, "test-db.json");

beforeEach(() => {
  process.env.AUTH_PROVIDER = "server";
  process.env.DB_PROVIDER = "local";
  process.env.UNITEST_LOCAL_DB_PATH = testDbFile;
  process.env.SESSION_SECRET = "unitest_m3_test_secret_32_bytes_minimum_key_99";
  process.env.TEACHER_APPROVAL_CODE = "INST-TEACHER-2026";
  enableTestEmailCapture();
  if (fs.existsSync(testDbFile)) {
    fs.unlinkSync(testDbFile);
  }
  resetDatabaseAdapterCacheForTests();
});

afterAll(() => {
  disableTestEmailCapture();
  try {
    fs.rmSync(tmpDbDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
});

const sampleAssessment: Assessment = {
  id: "assess_m3_1",
  title: "Graph Theory Diagnostic",
  subject: "Computer Science",
  academicLevel: "Undergraduate",
  mode: "student",
  lifecycleStatus: "ready",
  attemptNumber: 1,
  isPreview: false,
  sharedWithClassroom: true,
  createdAt: new Date().toISOString(),
  durationMinutes: 15,
  totalMarks: 2,
  materialSummary: "BFS and Dijkstra shortest paths",
  extractedConcepts: [],
  questions: [
    {
      id: "q1",
      type: "mcq",
      questionText: "Which data structure powers Breadth-First Search?",
      options: ["Stack", "Queue", "Heap", "Hash Table"],
      correctAnswer: "Queue",
      expectedAnswer: "FIFO Queue",
      explanation: "BFS explores vertices level by level using a FIFO queue.",
      difficulty: "easy",
      bloomLevel: "remember",
      topic: "Graphs",
      concept: "BFS Traversal",
      maxMarks: 2,
      rubric: [{ criterion: "Selects Queue", maxPoints: 2, description: "FIFO" }],
      sourceReference: null,
      educatorApproved: false,
    },
  ],
  targetConcepts: ["BFS Traversal"],
  educatorApproved: false,
};

function makeResult(
  id: string,
  assessmentId: string,
  sharedWithClassroom: boolean
): AssessmentResult {
  return {
    id,
    assessmentId,
    sharedWithClassroom,
    isPreview: false,
    attemptNumber: 1,
    assessmentTitle: "Graph Theory Diagnostic",
    subject: "Computer Science",
    academicLevel: "Undergraduate",
    mode: "student",
    submittedAt: new Date().toISOString(),
    durationTakenSeconds: 95,
    totalMarksAwarded: 1,
    totalMaxMarks: 2,
    percentage: 50,
    evaluations: [
      {
        questionId: "q1",
        marksAwarded: 1,
        maxMarks: 2,
        correctness: "partial",
        explanation: "BFS uses FIFO Queue",
        identifiedMisconception: "Confused DFS stack with BFS queue",
        relevantConcept: "BFS Traversal",
        topic: "Graphs",
        bloomLevel: "remember",
        difficulty: "easy",
        recommendedRevision: "Review BFS queue trace",
        constructiveFeedback: "Partial",
        studentResponse: "Stack",
      },
    ],
    unlockedQuestions: sampleAssessment.questions,
    strengths: [],
    weaknesses: ["BFS Traversal"],
    misconceptionsSummary: ["Confused DFS stack with BFS queue"],
    overallDecision: "practice",
    overallDecisionRationale: "Practice BFS trace.",
    revisionPlan: [
      {
        id: "rev_1",
        concept: "BFS Traversal",
        topic: "Graphs",
        priority: "high",
        activityTitle: "Trace BFS on 5-node graph",
        studyGuidance: "Write queue state per step.",
        whyRecommended: "Missed Q1 on BFS queue.",
        targetBloomNext: "apply",
        estimatedMinutes: 10,
      },
    ],
    conceptDeltas: [
      {
        concept: "BFS Traversal",
        topic: "Graphs",
        before: null,
        after: 44,
        status: "developing",
      },
    ],
    bloomBreakdown: [
      { bloomLevel: "remember", awarded: 1, max: 2, percentage: 50, count: 1 },
    ],
    difficultyBreakdown: [
      { difficulty: "easy", awarded: 1, max: 2, percentage: 50, count: 1 },
    ],
    updatedMasteryProfile: [
      {
        concept: "BFS Traversal",
        topic: "Graphs",
        subject: "Computer Science",
        status: "developing",
        masteryScore: 44,
        previousScore: null,
        delta: null,
        questionsAttempted: 1,
        highestBloomDemonstrated: null,
        misconceptions: ["Confused DFS stack with BFS queue"],
        recommendedAction: "practice",
        explanation: "Initial score 44%.",
        lastAssessedAt: new Date().toISOString(),
        history: [],
      },
    ],
  };
}

describe("Milestone 3 — Authentication, Cryptographic Password Hashing & Sessions", () => {
  it("hashes passwords with scrypt, rejects weak/duplicate signups, and validates sessions", async () => {
    await expect(
      registerUserAccount({
        fullName: "Weak User",
        email: "weak@education.invalid",
        password: "short",
        role: "student",
      })
    ).rejects.toThrow("at least 8 characters");

    const signup = await registerUserAccount({
      fullName: "Riya Verma",
      email: "Riya@university.invalid",
      password: "StrongPassword99",
      role: "student",
      institution: "IIT Bombay",
      academicLevel: "Undergraduate",
    });

    expect(signup.user.email).toBe("riya@university.invalid");
    expect(signup.user.role).toBe("student");

    // Verify plaintext password is NEVER stored in authCredentials
    const cred = await getDatabaseAdapter().getCredentialByUid(signup.user.uid);
    expect(cred?.passwordHash.startsWith("scrypt$")).toBe(true);
    expect(cred?.passwordHash).not.toContain("StrongPassword99");
    expect(await verifyPasswordScrypt("StrongPassword99", cred!.passwordHash)).toBe(
      true
    );

    // Reject duplicate email
    await expect(
      registerUserAccount({
        fullName: "Duplicate Riya",
        email: "riya@university.invalid",
        password: "AnotherPassword12",
        role: "teacher",
      })
    ).rejects.toThrow("already exists");

    // Verify session resolution & tampered cookie rejection
    const resolved = await resolveUserFromCookieValue(signup.sessionCookieValue);
    expect(resolved?.user.uid).toBe(signup.user.uid);

    const tamperedCookie = `${signup.sessionCookieValue.slice(0, -3)}XYZ`;
    expect(await resolveUserFromCookieValue(tamperedCookie)).toBeNull();

    // Verify expired session token rejection
    const expiredCookie = signSessionCookieValue({
      sid: resolved!.sid,
      uid: signup.user.uid,
      provider: "server",
      iat: 1000,
      exp: 1005,
    });
    expect(verifySessionCookieValue(expiredCookie)).toBeNull();
  });

  it("supports password reset and revokes all prior sessions upon password change", async () => {
    const signup = await registerUserAccount({
      fullName: "Karan Mehta",
      email: "karan@education.invalid",
      password: "InitialPassword123",
      role: "student",
    });

    const resetInit = await initiatePasswordReset("karan@education.invalid");
    expect(resetInit.ok).toBe(true);
    expect("devResetToken" in resetInit).toBe(false);

    // Extract single-use token from captured transactional outbox
    const resetEmail = getCapturedTestEmails().find(
      (e) => e.category === "password_reset" && e.to === "karan@education.invalid"
    );
    expect(resetEmail).toBeDefined();
    const tokenMatch = resetEmail!.text.match(/token=([A-Za-z0-9_-]+)/);
    expect(tokenMatch?.[1]).toBeTruthy();

    await completePasswordReset({
      email: "karan@education.invalid",
      token: decodeURIComponent(tokenMatch![1]!),
      newPassword: "UpdatedPassword456",
    });

    // Old session cookie must now be revoked!
    expect(await resolveUserFromCookieValue(signup.sessionCookieValue)).toBeNull();

    // Old password must fail; new password must succeed
    await expect(
      authenticateUserLogin({
        email: "karan@education.invalid",
        password: "InitialPassword123",
      })
    ).rejects.toThrow("Invalid email address or password");

    const relogin = await authenticateUserLogin({
      email: "karan@education.invalid",
      password: "UpdatedPassword456",
    });
    expect(relogin.user.uid).toBe(signup.user.uid);
  });
});

describe("Milestone 3 — RBAC, Teacher Verification, Classroom Privacy & Cross-User Isolation", () => {
  it("blocks unverified teachers from creating classrooms until verified, and isolates enrolled vs unenrolled students", async () => {
    const teacherSignup = await registerUserAccount({
      fullName: "Prof. Ananya Rao",
      email: "ananya.rao@college.invalid",
      password: "TeacherPassword88",
      role: "teacher",
    });
    expect(teacherSignup.user.teacherVerified).toBe(false);
    expect("devVerificationCode" in teacherSignup).toBe(false);

    // Unverified teacher MUST be blocked from creating classrooms (403 TEACHER_VERIFICATION_REQUIRED)
    await expect(
      createClassroomForTeacher(teacherSignup.user, {
        name: "CS301 Algorithms",
        subject: "Computer Science",
      })
    ).rejects.toThrow("verify your educator account");

    // Extract emailed 6-digit code and confirm email verification ALONE does NOT authorize teacher!
    const teacherVerifyEmail = getCapturedTestEmails().find(
      (e) => e.category === "verification" && e.to === "ananya.rao@college.invalid"
    );
    const codeMatch = teacherVerifyEmail!.text.match(/Verification Code:\s*(\d{6})/);
    const emailVerifiedOnly = await verifyEmailOwnership({
      uid: teacherSignup.user.uid,
      code: codeMatch![1]!,
    });
    expect(emailVerifiedOnly.emailVerified).toBe(true);
    expect(emailVerifiedOnly.teacherVerified).toBe(false);

    await expect(
      createClassroomForTeacher(emailVerifiedOnly, {
        name: "CS301 Algorithms",
        subject: "Computer Science",
      })
    ).rejects.toThrow("verify your educator account");

    // Authorize educator account separately using institutional educator approval code
    const verifiedTeacher = await approveTeacherAccount({
      uid: teacherSignup.user.uid,
      approvalCode: "INST-TEACHER-2026",
    });
    expect(verifiedTeacher.teacherVerified).toBe(true);

    // Verified teacher creates Classroom 1
    const classroom = await createClassroomForTeacher(verifiedTeacher, {
      name: "CS301 Algorithms",
      subject: "Computer Science",
    });
    expect(classroom.enrollmentCode).toMatch(/^UT-[A-Z0-9]{6}$/);

    // Second teacher cannot inspect Prof. Rao's classroom!
    const otherTeacherSignup = await registerUserAccount({
      fullName: "Prof. Vikram Sen",
      email: "vikram@college.invalid",
      password: "TeacherPassword99",
      role: "teacher",
      teacherApprovalCode: "INST-TEACHER-2026",
    });
    const verifiedOtherTeacher = otherTeacherSignup.user;
    expect(verifiedOtherTeacher.teacherVerified).toBe(true);
    await expect(
      getAuthorizedClassroomAnalytics(verifiedOtherTeacher, classroom.id)
    ).rejects.toThrow("Access denied");

    // Create Student Enrolled & Student Unenrolled
    const studentEnrolled = (
      await registerUserAccount({
        fullName: "Enrolled Student",
        email: "enrolled@student.invalid",
        password: "StudentPassword11",
        role: "student",
      })
    ).user;

    const studentOutsider = (
      await registerUserAccount({
        fullName: "Outsider Student",
        email: "outsider@student.invalid",
        password: "StudentPassword22",
        role: "student",
      })
    ).user;

    // Student cannot create classrooms (403 FORBIDDEN_ROLE)
    await expect(
      createClassroomForTeacher(studentEnrolled, {
        name: "Fake Class",
        subject: "CS",
      })
    ).rejects.toThrow("Only teacher accounts");

    // Save one shared result, one private self-practice result, and private tutor chat for Enrolled Student
    const wsEnrolled = `user:${studentEnrolled.uid}`;
    const wsOutsider = `user:${studentOutsider.uid}`;

    await workspaceRepository.saveAssessment(wsEnrolled, sampleAssessment);
    const sharedRes = makeResult("res_shared", "assess_m3_1", true);
    await workspaceRepository.saveEvaluationResult(
      wsEnrolled,
      sampleAssessment,
      sharedRes,
      sharedRes.updatedMasteryProfile
    );

    const privateAssess: Assessment = { ...sampleAssessment, id: "assess_private" };
    const privateRes = makeResult("res_private", "assess_private", false);
    await workspaceRepository.saveEvaluationResult(
      wsEnrolled,
      privateAssess,
      privateRes,
      privateRes.updatedMasteryProfile
    );
    await workspaceRepository.saveTutorHistory(wsEnrolled, [
      {
        id: "t1",
        role: "user",
        content: "Private tutor question",
        createdAt: new Date().toISOString(),
      },
    ]);

    // Save result for Outsider Student
    const outsiderRes = makeResult("res_outsider", "assess_out", true);
    await workspaceRepository.saveEvaluationResult(
      wsOutsider,
      { ...sampleAssessment, id: "assess_out" },
      outsiderRes,
      outsiderRes.updatedMasteryProfile
    );

    // Cross-user isolation: Enrolled Student never sees Outsider Student's results
    const enrolledSnapshot = await workspaceRepository.getWorkspace(wsEnrolled);
    expect(enrolledSnapshot.results.map((r) => r.id)).not.toContain("res_outsider");

    // Enrolled Student joins Prof. Rao's classroom
    await joinClassroomWithCode(studentEnrolled, {
      enrollmentCode: classroom.enrollmentCode,
      shareAssessments: true,
    });

    const analytics = await getAuthorizedClassroomAnalytics(
      verifiedTeacher,
      classroom.id
    );
    expect(analytics.summary.enrolledCount).toBe(1);
    expect(analytics.students).toHaveLength(1);
    expect(analytics.students[0]?.studentId).toBe(studentEnrolled.uid);
    // Teacher sees ONLY the 1 shared assessment (NOT the private self-practice result, NOT Outsider Student, and NO tutor chat!)
    expect(analytics.students[0]?.completedCount).toBe(1);
    expect(analytics.students[0]?.recentResults[0]?.id).toBe("res_shared");
    expect("tutorHistory" in analytics.students[0]!).toBe(false);

    // Leaving classroom immediately revokes teacher access
    await leaveClassroomEnrollment(studentEnrolled, classroom.id);
    const afterLeave = await getAuthorizedClassroomAnalytics(
      verifiedTeacher,
      classroom.id
    );
    expect(afterLeave.students).toHaveLength(0);
  });

  it("prevents role self-modification in updateSafeUserProfile", async () => {
    const student = (
      await registerUserAccount({
        fullName: "Safe Student",
        email: "safe@student.invalid",
        password: "SafePassword123",
        role: "student",
      })
    ).user;

    const updated = await updateSafeUserProfile(student.uid, {
      fullName: "Updated Student Name",
      institution: "NIT Surathkal",
    });
    expect(updated.role).toBe("student");
    expect(updated.teacherVerified).toBe(false);
    expect(updated.institution).toBe("NIT Surathkal");
  });
});

describe("Milestone 3 — Assessment Lifecycle, Duplicate Locks, Production Guard & Markdown LaTeX", () => {
  it("prevents concurrent duplicate evaluation locks and transitions completed attempts", async () => {
    const user = (
      await registerUserAccount({
        fullName: "Lifecycle Student",
        email: "lifecycle@student.invalid",
        password: "LifecyclePassword1",
        role: "student",
      })
    ).user;
    const wsKey = `user:${user.uid}`;

    expect(
      await workspaceRepository.acquireEvaluationLock(wsKey, "assess_m3_1")
    ).toBe(true);
    // Concurrent duplicate submission lock returns false!
    expect(
      await workspaceRepository.acquireEvaluationLock(wsKey, "assess_m3_1")
    ).toBe(false);
    await workspaceRepository.releaseEvaluationLock(wsKey, "assess_m3_1");

    await workspaceRepository.saveAssessment(wsKey, sampleAssessment);
    expect(
      await workspaceRepository.findCompletedResultForAssessment(
        wsKey,
        "assess_m3_1"
      )
    ).toBeNull();

    const res = makeResult("res_life_1", "assess_m3_1", true);
    await workspaceRepository.saveEvaluationResult(
      wsKey,
      sampleAssessment,
      res,
      res.updatedMasteryProfile
    );

    // Assessment is now marked completed in both assessments & assessmentAttempts
    const storedAssess = await workspaceRepository.getAssessment(
      wsKey,
      "assess_m3_1"
    );
    expect(storedAssess?.lifecycleStatus).toBe("completed");
    expect(storedAssess?.completedResultId).toBe("res_life_1");

    const duplicateLookup =
      await workspaceRepository.findCompletedResultForAssessment(
        wsKey,
        "assess_m3_1"
      );
    expect(duplicateLookup?.id).toBe("res_life_1");
  });

  it("blocks ephemeral local file database in NODE_ENV=production on Cloud Run", () => {
    const origNodeEnv = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string>).NODE_ENV = "production";
      process.env.DB_PROVIDER = "local";
      delete process.env.ALLOW_EPHEMERAL_LOCAL_DB;
      resetDatabaseAdapterCacheForTests();

      expect(() => getDatabaseAdapter()).toThrow(DatabaseConfigError);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
      resetDatabaseAdapterCacheForTests();
    }
  });

  it("normalizes LaTeX delimiters outside code blocks without corrupting code snippets", () => {
    const raw =
      "Inline \\(E = mc^2\\) and block:\n\\[\\Delta S > 0\\]\n```python\nx = '\\(not_math\\)'\n```";
    const normalized = normalizeLatexDelimiters(raw);
    expect(normalized).toContain("$E = mc^2$");
    expect(normalized).toContain("$$\\Delta S > 0$$");
    expect(normalized).toContain("x = '\\(not_math\\)'");
  });
});
