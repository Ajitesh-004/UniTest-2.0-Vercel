import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_CONFIG, DB_CONFIG, UPLOAD_CONFIG } from "@/config";
import { POST as adaptiveNextPost } from "@/app/api/adaptive/next/route";
import { POST as auditPost } from "@/app/api/assessments/audit/route";
import { POST as evaluatePost } from "@/app/api/assessments/evaluate/route";
import { POST as generatePost } from "@/app/api/assessments/generate/route";
import { POST as regenerateItemPost } from "@/app/api/assessments/regenerate-item/route";
import { POST as changePasswordPost } from "@/app/api/auth/change-password/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { GET as meGet } from "@/app/api/auth/me/route";
import { POST as resetPasswordPost } from "@/app/api/auth/reset-password/route";
import { GET as listClassrooms, POST as createClassroom } from "@/app/api/classrooms/route";
import { GET as classroomAnalytics } from "@/app/api/classrooms/[id]/route";
import { POST as joinClassroom } from "@/app/api/classrooms/join/route";
import { POST as changeConsent } from "@/app/api/classrooms/consent/route";
import { POST as leaveClassroom } from "@/app/api/classrooms/leave/route";
import { POST as tutorChatPost } from "@/app/api/tutor/chat/route";
import { POST as tutorStreamPost } from "@/app/api/tutor/stream/route";
import { DELETE as workspaceDelete, GET as workspaceGet } from "@/app/api/workspace/route";
import {
  authenticateUserLogin,
  completePasswordReset,
  initiatePasswordReset,
  registerUserAccount,
  resendVerificationEmail,
  resolveUserFromCookieValue,
  verifyEmailOwnership,
} from "@/lib/auth/service";
import {
  createClassroomForTeacher,
  joinClassroomWithCode,
} from "@/lib/classrooms/service";
import {
  DatabaseConfigError,
  getDatabaseAdapter,
  resetDatabaseAdapterCacheForTests,
} from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import {
  disableTestEmailCapture,
  enableTestEmailCapture,
  getCapturedTestEmails,
  setTestEmailFailureSimulation,
} from "@/lib/email/service";
import { streamContextualTutorReply } from "@/lib/gemini/tutor";
import type { Assessment, AssessmentResult } from "@/lib/schemas";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";
import { getClientRateKey } from "@/lib/session";
import { workspaceRepository } from "@/lib/storage/repository";

let mockedCookieHeaderValue: string | undefined;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      if (name === AUTH_CONFIG.sessionCookieName && mockedCookieHeaderValue) {
        return { name, value: mockedCookieHeaderValue };
      }
      return undefined;
    },
  }),
  headers: async () => new Headers(),
}));

const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), "unitest-m5-test-"));
const testDbFile = path.join(tmpDbDir, "test-m5-db.json");

beforeEach(() => {
  mockedCookieHeaderValue = undefined;
  process.env.AUTH_PROVIDER = "server";
  process.env.DB_PROVIDER = "local";
  process.env.UNITEST_LOCAL_DB_PATH = testDbFile;
  process.env.SESSION_SECRET = "unitest_m5_test_secret_32_bytes_minimum_key_88";
  process.env.APP_BASE_URL = "http://localhost:3000";
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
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
  id: "assess_m5_1",
  title: "Distributed Systems Consensus",
  subject: "Computer Science",
  academicLevel: "Undergraduate",
  mode: "student",
  lifecycleStatus: "ready",
  attemptNumber: 1,
  isPreview: false,
  sharedWithClassroom: true,
  createdAt: new Date().toISOString(),
  durationMinutes: 20,
  totalMarks: 2,
  materialSummary: "Raft leader election and log replication",
  extractedConcepts: [],
  questions: [
    {
      id: "q1",
      type: "mcq",
      questionText: "Which safety property guarantees at most one leader per term in Raft?",
      options: [
        "Election Safety",
        "Leader Append-Only",
        "Log Matching",
        "State Machine Safety",
      ],
      correctAnswer: "Election Safety",
      expectedAnswer: "Election Safety",
      explanation: "Election Safety ensures at most one leader can be elected in a given term.",
      difficulty: "medium",
      bloomLevel: "understand",
      topic: "Consensus",
      concept: "Raft Leader Election",
      maxMarks: 2,
      rubric: [{ criterion: "Election Safety", maxPoints: 2, description: "Correct property" }],
      sourceReference: null,
      educatorApproved: false,
    },
  ],
  targetConcepts: ["Raft Leader Election"],
  educatorApproved: false,
};

const sampleResult: AssessmentResult = {
  id: "res_m5_1",
  assessmentId: "assess_m5_1",
  attemptNumber: 1,
  isPreview: false,
  sharedWithClassroom: true,
  assessmentTitle: "Distributed Systems Consensus",
  subject: "Computer Science",
  academicLevel: "Undergraduate",
  mode: "student",
  submittedAt: new Date().toISOString(),
  durationTakenSeconds: 120,
  totalMarksAwarded: 2,
  totalMaxMarks: 2,
  percentage: 100,
  evaluations: [
    {
      questionId: "q1",
      marksAwarded: 2,
      maxMarks: 2,
      correctness: "correct",
      explanation: "Election Safety guarantees at most one leader per term.",
      identifiedMisconception: null,
      relevantConcept: "Raft Leader Election",
      topic: "Consensus",
      bloomLevel: "understand",
      difficulty: "medium",
      recommendedRevision: "Review Log Matching",
      constructiveFeedback: "Accurate!",
      studentResponse: "Election Safety",
    },
  ],
  unlockedQuestions: sampleAssessment.questions,
  strengths: ["Raft Leader Election"],
  weaknesses: [],
  misconceptionsSummary: [],
  overallDecision: "advance",
  overallDecisionRationale: "Mastered Raft Leader Election.",
  revisionPlan: [],
  conceptDeltas: [],
  bloomBreakdown: [],
  difficultyBreakdown: [],
  updatedMasteryProfile: [
    {
      concept: "Raft Leader Election",
      topic: "Consensus",
      subject: "Computer Science",
      status: "mastered",
      masteryScore: 88,
      previousScore: null,
      delta: null,
      questionsAttempted: 1,
      highestBloomDemonstrated: "understand",
      misconceptions: [],
      recommendedAction: "advance",
      explanation: "Strong mastery.",
      lastAssessedAt: new Date().toISOString(),
      history: [],
    },
  ],
};

describe("Milestone 5 — NeonDB Config Guards & Platform-Aware Upload Caps", () => {
  it("fails fast with DatabaseConfigError when DB_PROVIDER=postgres and DATABASE_URL is missing", () => {
    const prevDbUrl = process.env.DATABASE_URL;
    try {
      process.env.DB_PROVIDER = "postgres";
      delete process.env.DATABASE_URL;
      resetDatabaseAdapterCacheForTests();

      expect(DB_CONFIG.provider).toBe("postgres");
      expect(() => getDatabaseAdapter()).toThrow(DatabaseConfigError);
    } finally {
      if (prevDbUrl !== undefined) process.env.DATABASE_URL = prevDbUrl;
      process.env.DB_PROVIDER = "local";
      resetDatabaseAdapterCacheForTests();
    }
  });

  it("adapts upload and serialized payload limits automatically between Cloud Run and Vercel runtimes", async () => {
    delete process.env.VERCEL;
    expect(UPLOAD_CONFIG.isVercelRuntime).toBe(false);
    expect(UPLOAD_CONFIG.maxUploadSizeMb).toBe(15);
    expect(UPLOAD_CONFIG.maxSerializedRequestBytes).toBe(28 * 1024 * 1024);

    process.env.VERCEL = "1";
    expect(UPLOAD_CONFIG.isVercelRuntime).toBe(true);
    expect(UPLOAD_CONFIG.maxUploadSizeMb).toBe(3);
    expect(UPLOAD_CONFIG.maxSerializedRequestBytes).toBe(4_350_000);
    delete process.env.VERCEL;

    // Enforce serialized payload cap via readValidatedJsonBody (413 PAYLOAD_TOO_LARGE)
    const oversizedReq = new Request("http://localhost:3000/api/assessments/evaluate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: "x".repeat(2048) }),
    });
    await expect(readValidatedJsonBody(oversizedReq, 512)).rejects.toThrow(
      PayloadTooLargeError
    );
  });
});

describe("Milestone 5 — Atomic Auth Concurrency & Awaited Email Delivery", () => {
  it("prevents race conditions across concurrent duplicate signups, 5-attempt verification lockout, resend cooldown, and single-use password reset", async () => {
    // 1. Concurrent duplicate signup race: exactly 1 succeeds, 1 fails with 409 EMAIL_EXISTS
    const signupRace = await Promise.allSettled([
      registerUserAccount({
        fullName: "Concurrent One",
        email: "race@university.invalid",
        password: "RacePassword123",
        role: "student",
      }),
      registerUserAccount({
        fullName: "Concurrent Two",
        email: "RACE@university.invalid",
        password: "RacePassword456",
        role: "student",
      }),
    ]);
    const fulfilled = signupRace.filter((r) => r.status === "fulfilled");
    const rejected = signupRace.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const winner = (
      fulfilled[0] as PromiseFulfilledResult<
        Awaited<ReturnType<typeof registerUserAccount>>
      >
    ).value;

    // 2. Concurrent brute-force verification race: 10 parallel wrong code guesses cannot bypass 5-attempt lockout
    const bruteRace = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        verifyEmailOwnership({ uid: winner.user.uid, code: "999999" })
      )
    );
    expect(bruteRace.every((r) => r.status === "rejected")).toBe(true);
    const credAfterBrute = await getDatabaseAdapter().getCredentialByUid(
      winner.user.uid
    );
    expect(credAfterBrute?.verificationCodeHash).toBeNull();
    expect(credAfterBrute?.verificationAttempts).toBe(5);

    // 3. Concurrent resend cooldown race after backdating cooldown: only 1 email sent out of 5 parallel calls
    await getDatabaseAdapter().saveCredential({
      ...credAfterBrute!,
      lastVerificationSentAt: new Date(Date.now() - 65_000).toISOString(),
    });
    const emailsBefore = getCapturedTestEmails().length;
    const resendRace = await Promise.allSettled(
      Array.from({ length: 5 }, () => resendVerificationEmail(winner.user.uid))
    );
    expect(resendRace.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(resendRace.filter((r) => r.status === "rejected")).toHaveLength(4);
    expect(getCapturedTestEmails().length - emailsBefore).toBe(1);

    // 4. Concurrent single-use password reset token race: 5 parallel reset submissions succeed at most once
    await initiatePasswordReset("race@university.invalid");
    const resetMail = getCapturedTestEmails()
      .filter((e) => e.category === "password_reset" && e.to === "race@university.invalid")
      .pop()!;
    const resetToken = decodeURIComponent(
      resetMail.text.match(/token=([A-Za-z0-9_-]+)/)![1]!
    );

    const resetConsumeRace = await Promise.allSettled(
      Array.from({ length: 5 }, (_, idx) =>
        completePasswordReset({
          email: "race@university.invalid",
          token: resetToken,
          newPassword: `NewStrongPass10${idx}`,
        })
      )
    );
    expect(resetConsumeRace.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(resetConsumeRace.filter((r) => r.status === "rejected")).toHaveLength(4);
  });

  it("awaits transactional email delivery, rolls back cooldowns on SMTP failure, and generates clean anti-phishing links", async () => {
    setTestEmailFailureSimulation(true);
    let failUid = "";
    try {
      const signup = await registerUserAccount({
        fullName: "Transport Fail Student",
        email: "smtpfail@university.invalid",
        password: "SmtpPassword123",
        role: "student",
      });
      failUid = signup.user.uid;
      expect(signup.emailDeliveryConfigured).toBe(true);
      expect(signup.emailSent).toBe(false);

      // Backdate initial signup timestamp and confirm failed resend surfaces 502 AND rolls back cooldown
      const db = getDatabaseAdapter();
      const cred = await db.getCredentialByUid(failUid);
      await db.saveCredential({
        ...cred!,
        lastVerificationSentAt: new Date(Date.now() - 65_000).toISOString(),
      });

      await expect(resendVerificationEmail(failUid)).rejects.toThrow(
        "Unable to deliver verification email"
      );

      // Password reset: BOTH unknown and registered emails return identical generic result (strict enumeration protection!)
      // while rolling back cooldown & token hashes on registered accounts so immediate retries work once SMTP recovers
      const unknownWhileDown = await initiatePasswordReset("unknown@university.invalid");
      const knownWhileDown = await initiatePasswordReset("smtpfail@university.invalid");
      expect(knownWhileDown).toEqual(unknownWhileDown);

      const rolledBackCred = await db.getCredentialByUid(failUid);
      expect(rolledBackCred?.resetTokenHash).toBeNull();
      expect(rolledBackCred?.lastResetSentAt).toBeNull();
    } finally {
      setTestEmailFailureSimulation(false);
    }

    // Immediate retries succeed without waiting 60s because failed attempts rolled back cooldown timestamps!
    const retryResend = await resendVerificationEmail(failUid);
    expect(retryResend.emailSent).toBe(true);

    const retryReset = await initiatePasswordReset("smtpfail@university.invalid");
    expect(retryReset.ok).toBe(true);

    // Verify local HTTP emails avoid deceptive <a href="http://localhost..."> anchors while preserving exact URLs
    const capturedLocal = getCapturedTestEmails().filter(
      (e) => e.to === "smtpfail@university.invalid"
    );
    expect(capturedLocal).toHaveLength(2);
    for (const msg of capturedLocal) {
      expect(msg.html).not.toContain('href="http://localhost:3000');
      expect(msg.html).toContain("http://localhost:3000/");
    }

    // Verify HTTPS production origin renders clickable <a href="https://..."> + visible fallback URL
    process.env.APP_BASE_URL = "https://unitest.example.edu";
    try {
      const httpsSignup = await registerUserAccount({
        fullName: "Https Link User",
        email: "httpsuser@university.invalid",
        password: "HttpsPassword123",
        role: "student",
      });
      expect(httpsSignup.emailSent).toBe(true);
      const httpsMail = getCapturedTestEmails()
        .filter((e) => e.to === "httpsuser@university.invalid")
        .pop()!;
      expect(httpsMail.html).toContain(
        'href="https://unitest.example.edu/verify-email?email=httpsuser%40university.invalid&token='
      );
      expect(httpsMail.html).toContain("Direct link:");
    } finally {
      process.env.APP_BASE_URL = "http://localhost:3000";
    }
  });
});

describe("Milestone 5 — Public Gemini API Protection, CSRF, Spoof-Resistant Rate Limits & Durable Locks", () => {
  it("blocks unauthenticated (401) and unverified-email (403) callers across all Gemini endpoints BEFORE invoking Gemini", async () => {
    const prevGeminiKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY; // Proves Gemini client is never reached when auth/verification gates reject!

    try {
      const endpoints: Array<(req: Request) => Promise<Response>> = [
        generatePost,
        evaluatePost,
        adaptiveNextPost,
        tutorStreamPost,
        tutorChatPost,
        regenerateItemPost,
        auditPost,
      ];

      // 1. Unauthenticated caller -> HTTP 401 on every single Gemini endpoint
      mockedCookieHeaderValue = undefined;
      for (const handler of endpoints) {
        const res = await handler(
          new Request("http://localhost:3000/api/ai", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "http://localhost:3000",
            },
            body: JSON.stringify({}),
          })
        );
        expect(res.status).toBe(401);
      }

      // 2. Authenticated but UNVERIFIED student -> HTTP 403 EMAIL_VERIFICATION_REQUIRED
      const unverifiedStudent = await registerUserAccount({
        fullName: "Unverified Student",
        email: "unverified.student@university.invalid",
        password: "StudentPass123",
        role: "student",
      });
      mockedCookieHeaderValue = unverifiedStudent.sessionCookieValue;

      for (const handler of [
        generatePost,
        evaluatePost,
        adaptiveNextPost,
        tutorStreamPost,
        tutorChatPost,
      ]) {
        const res = await handler(
          new Request("http://localhost:3000/api/ai", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "http://localhost:3000",
            },
            body: JSON.stringify({}),
          })
        );
        expect(res.status).toBe(403);
        const data = await res.json();
        expect(data.code).toBe("EMAIL_VERIFICATION_REQUIRED");
      }

      // 3. Authenticated but UNVERIFIED teacher -> HTTP 403 EMAIL_VERIFICATION_REQUIRED on educator AI endpoints
      const unverifiedTeacher = await registerUserAccount({
        fullName: "Unverified Teacher",
        email: "unverified.teacher@university.invalid",
        password: "TeacherPass123",
        role: "teacher",
      });
      mockedCookieHeaderValue = unverifiedTeacher.sessionCookieValue;

      for (const handler of [generatePost, regenerateItemPost, auditPost]) {
        const res = await handler(
          new Request("http://localhost:3000/api/ai", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "http://localhost:3000",
            },
            body: JSON.stringify({ mode: "educator" }),
          })
        );
        expect(res.status).toBe(403);
        const data = await res.json();
        expect(data.code).toBe("EMAIL_VERIFICATION_REQUIRED");
      }
    } finally {
      if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
    }
  });

  it("revokes the cookie on same-origin logout and keeps a later account independent", async () => {
    const first = await registerUserAccount({ fullName: "First fixture student", email: "logout-first@example.test",
      password: `Fixture-${crypto.randomUUID()}!`, role: "student" });
    const second = await registerUserAccount({ fullName: "Second fixture student", email: "logout-second@example.test",
      password: `Fixture-${crypto.randomUUID()}!`, role: "student" });
    mockedCookieHeaderValue = first.sessionCookieValue;
    const response = await logoutPost(new Request("http://localhost:3000/api/auth/logout", {
      method: "POST", headers: { Origin: "http://localhost:3000", "Sec-Fetch-Site": "same-origin" },
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await resolveUserFromCookieValue(first.sessionCookieValue)).toBeNull();
    expect((await resolveUserFromCookieValue(second.sessionCookieValue))?.user.uid).toBe(second.user.uid);
  });

  it("rejects cross-site CSRF requests (403) and defeats client-prepended X-Forwarded-For rate-limit spoofing", async () => {
    const crossSiteReq = new Request("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: {
        Origin: "https://malicious.attacker.example",
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(() => verifyCsrfOrigin(crossSiteReq)).toThrow(CsrfValidationError);

    const logoutRes = await logoutPost(crossSiteReq);
    expect(logoutRes.status).toBe(403);

    // Spoofed X-Forwarded-For headers with rotating fake prefixes still resolve the rightmost proxy-appended IP
    const reqSpoof1 = new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.11, 203.0.113.77" },
    });
    const reqSpoof2 = new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.22, 203.0.113.77" },
    });
    vi.stubEnv("K_SERVICE", "cloud-run-fixture");
    try {
      expect(await getClientRateKey("fallback", reqSpoof1)).toBe("203.0.113.77");
      expect(await getClientRateKey("fallback", reqSpoof2)).toBe("203.0.113.77");
    } finally {
      vi.unstubAllEnvs();
    }

    // Distributed rate limit enforces limit and returns retryAfterSeconds
    expect((await enforceDistributedRateLimit("test_bucket_m5", 2)).allowed).toBe(true);
    expect((await enforceDistributedRateLimit("test_bucket_m5", 2)).allowed).toBe(true);
    const blocked = await enforceDistributedRateLimit("test_bucket_m5", 2);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    // Stale evaluation lock automatically recovers once TTL expires
    const wsKey = "user:usr_stale_lock_test";
    expect(await workspaceRepository.acquireEvaluationLock(wsKey, "a1", 0.05)).toBe(true);
    expect(await workspaceRepository.acquireEvaluationLock(wsKey, "a1", 0.05)).toBe(false);
    await new Promise((r) => setTimeout(r, 80));
    expect(await workspaceRepository.acquireEvaluationLock(wsKey, "a1", 0.05)).toBe(true);
    await workspaceRepository.releaseEvaluationLock(wsKey, "a1");
  });
});

describe("Milestone 5 — Scoped Workspace Deletion (DELETE /api/workspace) & Tutor Stream Fallback", () => {
  it("validates classroom APIs against the active verified session, enrollment, and explicit confirmation", async () => {
    const db = getDatabaseAdapter();
    const teacher = await registerUserAccount({ fullName: "Fixture Instructor", email: "teacher@example.invalid", password: "FixtureTeacher123", role: "teacher" });
    const student = await registerUserAccount({ fullName: "Fixture Student", email: "student@example.invalid", password: "FixtureStudent123", role: "student" });
    const other = await registerUserAccount({ fullName: "Other Instructor", email: "other@example.invalid", password: "FixtureOther123", role: "teacher" });
    const request = (body: unknown) => new Request("http://localhost:3000/api/classrooms", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body),
    });
    const details = { name: "Fixture Classroom", subject: "Science" };
    mockedCookieHeaderValue = teacher.sessionCookieValue;
    expect((await listClassrooms()).status).toBe(403);
    expect((await createClassroom(request(details))).status).toBe(403);
    await db.saveUser({ ...teacher.user, emailVerified: true });
    const created = await createClassroom(request(details));
    expect(created.status).toBe(201);
    const { classroom } = await created.json();
    const analytics = () => classroomAnalytics(new Request("http://localhost:3000/api/classrooms"), { params: Promise.resolve({ id: classroom.id }) });
    expect((await (await analytics()).json()).students).toEqual([]);

    await db.saveUser({ ...other.user, emailVerified: true, teacherVerified: true });
    mockedCookieHeaderValue = other.sessionCookieValue;
    expect((await analytics()).status).toBe(403);
    expect((await (await listClassrooms()).json()).classrooms).toEqual([]);
    expect((await joinClassroom(request({ action: "review", enrollmentCode: classroom.enrollmentCode }))).status).toBe(403);

    mockedCookieHeaderValue = student.sessionCookieValue;
    const review = { action: "review", enrollmentCode: classroom.enrollmentCode };
    expect((await joinClassroom(request(review))).status).toBe(403);
    await db.saveUser({ ...student.user, emailVerified: true });
    expect((await createClassroom(request(details))).status).toBe(403);
    expect((await analytics()).status).toBe(403);
    const reviewed = await joinClassroom(request(review));
    expect(await reviewed.json()).toEqual({ classroom: { id: classroom.id, name: details.name, subject: details.subject, teacherName: teacher.user.fullName } });
    expect(await db.getEnrollment(classroom.id, student.user.uid)).toBeNull();
    const confirmed = { ...review, action: "join", classroomId: classroom.id, confirmed: true };
    expect((await joinClassroom(request({ ...confirmed, confirmed: false }))).status).toBe(400);
    expect((await joinClassroom(request({ ...confirmed, classroomId: "spoofed" }))).status).toBe(409);
    const joined = await joinClassroom(request(confirmed));
    expect(joined.status).toBe(200);
    const { enrollment } = await joined.json();
    expect(enrollment).toMatchObject({ shareAssessments: false, classroomId: classroom.id });
    const grant = { classroomId: classroom.id, enrollmentId: enrollment.id, expectedConsentId: null, granted: true, policyVersion: 1 };
    expect((await changeConsent(request({ ...grant, enrollmentId: "spoofed" }))).status).toBe(404);
    expect((await changeConsent(request(grant))).status).toBe(200);
    expect((await changeConsent(request(grant))).status).toBe(409);
    for (let attempt = 0; attempt < 7; attempt++) {
      expect((await joinClassroom(request(review))).status).toBe(200);
    }
    expect((await joinClassroom(request(review))).status).toBe(429);
    expect((await leaveClassroom(request({ classroomId: classroom.id }))).status).toBe(200);
    expect((await changeConsent(request(grant))).status).toBe(404);
    mockedCookieHeaderValue = teacher.sessionCookieValue;
    const finalAnalytics = await analytics();
    expect(finalAnalytics.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await finalAnalytics.json()).students).toEqual([]);
  });

  it("durably deletes personal workspace records on DELETE /api/workspace while preserving account, credentials, sessions, and classrooms", async () => {
    const teacherSignup = await registerUserAccount({
      fullName: "Prof. Meenakshi Sundaram",
      email: "meenakshi@university.invalid",
      password: "FacultyPassword99",
      role: "teacher",
    });
    const classroom = await createClassroomForTeacher({ ...teacherSignup.user, emailVerified: true }, {
      name: "CS410 Distributed Systems",
      subject: "Computer Science",
    });

    const studentSignup = await registerUserAccount({
      fullName: "Arjun Krishnan",
      email: "arjun@university.invalid",
      password: "StudentPassword99",
      role: "student",
    });
    await joinClassroomWithCode({ ...studentSignup.user, emailVerified: true }, {
      enrollmentCode: classroom.enrollmentCode,
      classroomId: classroom.id,
      confirmed: true,
    });

    const wsKey = `user:${studentSignup.user.uid}`;
    await workspaceRepository.saveAssessment(wsKey, sampleAssessment);
    await workspaceRepository.saveEvaluationResult(
      wsKey,
      sampleAssessment,
      sampleResult,
      sampleResult.updatedMasteryProfile
    );
    await workspaceRepository.saveTutorHistory(wsKey, [
      {
        id: "msg_1",
        role: "user",
        content: "Explain Raft Election Safety.",
        createdAt: new Date().toISOString(),
      },
    ]);

    mockedCookieHeaderValue = studentSignup.sessionCookieValue;

    // Missing confirmation body must be rejected with 400 CONFIRMATION_REQUIRED
    const unconfirmedRes = await workspaceDelete(
      new Request("http://localhost:3000/api/workspace", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:3000",
        },
        body: JSON.stringify({}),
      })
    );
    expect(unconfirmedRes.status).toBe(400);

    // Confirmed DELETE clears assessments, attempts, results, revision plans, mastery, and tutor chats
    const deleteRes = await workspaceDelete(
      new Request("http://localhost:3000/api/workspace", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:3000",
        },
        body: JSON.stringify({ confirm: "CLEAR" }),
      })
    );
    expect(deleteRes.status).toBe(200);
    const delBody = await deleteRes.json();
    expect(delBody.summary.deletedAssessments).toBe(1);
    expect(delBody.summary.deletedResults).toBe(1);

    // Reloading GET /api/workspace must NOT resurrect deleted records!
    const afterGetRes = await workspaceGet();
    const afterData = await afterGetRes.json();
    expect(afterData.results).toHaveLength(0);
    expect(afterData.activeStudentAssessments).toHaveLength(0);
    expect(afterData.masteryProfile).toHaveLength(0);
    expect(afterData.tutorHistory).toHaveLength(0);

    // Account, credentials, active session, and classroom enrollment MUST remain intact!
    const db = getDatabaseAdapter();
    expect(await db.getUserById(studentSignup.user.uid)).not.toBeNull();
    expect(await db.getCredentialByUid(studentSignup.user.uid)).not.toBeNull();
    expect(await db.listStudentEnrollments(studentSignup.user.uid)).toHaveLength(1);
  });

  it("falls back to secondary Gemini model when primary fails BEFORE streaming, and never duplicates partial chunks mid-stream", async () => {
    const attemptedModels: string[] = [];

    // Scenario A: Primary model fails with 404 before emitting any chunk -> falls back cleanly
    const fallbackStream = await streamContextualTutorReply(
      {
        message: "Explain Raft terms.",
        intent: "explain",
        history: [],
      },
      async ({ model }) => {
        attemptedModels.push(model);
        if (attemptedModels.length === 1) {
          throw new Error("404 Model gemini-4-hydrogen not found for API version");
        }
        return (async function* () {
          yield { text: "## Raft Terms\nLogical clock epochs." };
          yield { text: "\n---FOLLOWUPS---\nHow do elections time out?\nWhat is split vote?" };
        })();
      }
    );

    const linesA = (await new Response(fallbackStream).text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(attemptedModels.length).toBe(2);
    const doneEvent = linesA.find((e) => e.type === "done");
    expect(doneEvent).toBeDefined();
    expect(doneEvent.content).toContain("## Raft Terms");
    expect(doneEvent.suggestedFollowUps).toHaveLength(2);

    // Scenario B: Primary model emits partial delta then errors -> NEVER restarts on secondary model!
    let midStreamInvocations = 0;
    const midFailStream = await streamContextualTutorReply(
      {
        message: "Explain Raft log replication.",
        intent: "explain",
        history: [],
      },
      async () => {
        midStreamInvocations += 1;
        return (async function* () {
          yield { text: "## Partial Explanation\nFirst paragraph..." };
          throw new Error("503 Upstream stream reset mid-generation");
        })();
      }
    );

    const linesB = (await new Response(midFailStream).text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(midStreamInvocations).toBe(1);
    expect(linesB.filter((e) => e.type === "delta")).toHaveLength(1);
    expect(linesB[linesB.length - 1]?.type).toBe("error");
  });
});

function resolveIsolatedTestDatabaseUrl(): string | undefined {
  const candidate = process.env.TEST_DATABASE_URL?.trim();
  if (!candidate) return undefined;
  const url = new URL(candidate);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.pathname.startsWith("/unitest_test") ||
      candidate === process.env.DATABASE_URL?.trim()) {
    throw new Error("TEST_DATABASE_URL must target a disposable local PostgreSQL database named unitest_test.");
  }
  return candidate;
}

const resolvedTestDbUrl = resolveIsolatedTestDatabaseUrl();

// Live Isolated PostgreSQL Integration Suite (executes EXCLUSIVELY against a disposable local database)
describe.runIf(Boolean(resolvedTestDbUrl))(
  "Milestone 5 — Disposable PostgreSQL Integration",
  () => {
    const createdUids: string[] = [];
    const createdClassroomIds: string[] = [];
    let pgAdapter: PostgresDatabaseAdapter;

    beforeEach(() => {
      // Strictly erase DATABASE_URL inside test scope so production branch is unreachable
      delete process.env.DATABASE_URL;
      pgAdapter = new PostgresDatabaseAdapter(resolvedTestDbUrl!);
    });

    afterAll(async () => {
      if (pgAdapter) {
        await pgAdapter.close();
      }
      if (resolvedTestDbUrl && createdUids.length > 0) {
        const { Pool, neonConfig } = await import("@neondatabase/serverless");
        const wsMod = await import("ws");
        neonConfig.webSocketConstructor = wsMod.default;
        const cleanupPool = new Pool({ connectionString: resolvedTestDbUrl, max: 1 });
        for (const clsId of createdClassroomIds) {
          await cleanupPool.query("DELETE FROM classrooms WHERE id = $1", [clsId]);
        }
        for (const uid of createdUids) {
          await cleanupPool.query("DELETE FROM users WHERE uid = $1", [uid]);
          await cleanupPool.query(
            "DELETE FROM rate_limit_counters WHERE bucket_key LIKE $1",
            [`%${uid}%`]
          );
          await cleanupPool.query(
            "DELETE FROM evaluation_locks WHERE owner_user_id = $1",
            [uid]
          );
        }
        await cleanupPool.end();
      }
    });

    it("validates PostgreSQL schema constraints, ACID transactions, row-locked concurrency, rate limits, persistence across adapter restarts, and scoped deletion", async () => {
      await pgAdapter.ensureSchema();
      const now = new Date().toISOString();
      const studentUid = `usr_pg_stu_${Date.now()}`;
      const teacherUid = `usr_pg_tch_${Date.now()}`;
      createdUids.push(studentUid, teacherUid);

      // 1. ACID user + credential + session creation & duplicate normalized email rollback
      await pgAdapter.createUserWithCredentialAndSession({
        user: {
          uid: studentUid,
          email: `${studentUid}@devtest.unitest.local`,
          fullName: "Postgres Dev Branch Student",
          role: "student",
          emailVerified: false,
          teacherVerified: false,
          teacherVerificationStatus: "not_applicable",
          institution: "IIT Madras",
          academicLevel: "Undergraduate",
          department: "CSE",
          specialization: "",
          shareProgressWithClassrooms: true,
          createdAt: now,
          updatedAt: now,
        },
        credential: {
          uid: studentUid,
          emailNormalized: `${studentUid}@devtest.unitest.local`,
          passwordHash: "scrypt$dev$hash",
          verificationCodeHash: "abcd1234",
          verificationTokenHash: "efgh5678",
          verificationCodeExpiresAt: new Date(Date.now() + 600_000).toISOString(),
          verificationAttempts: 0,
          lastVerificationSentAt: now,
          updatedAt: now,
        },
        session: {
          sid: `sess_${studentUid}`,
          uid: studentUid,
          provider: "server",
          createdAt: now,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          revokedAt: null,
        },
      });

      // Duplicate normalized email must roll back cleanly with PostgresUniqueViolationError
      const dupUid = `${studentUid}_dup`;
      await expect(
        pgAdapter.createUserWithCredentialAndSession({
          user: {
            uid: dupUid,
            email: `${studentUid.toUpperCase()}@DEVTEST.UNITEST.LOCAL`,
            fullName: "Duplicate User",
            role: "student",
            emailVerified: false,
            teacherVerified: false,
            teacherVerificationStatus: "not_applicable",
            institution: "",
            academicLevel: "",
            department: "",
            specialization: "",
            shareProgressWithClassrooms: true,
            createdAt: now,
            updatedAt: now,
          },
          credential: {
            uid: dupUid,
            emailNormalized: `${studentUid}@devtest.unitest.local`,
            passwordHash: "scrypt$dup$hash",
            updatedAt: now,
          },
          session: {
            sid: `sess_${dupUid}`,
            uid: dupUid,
            provider: "server",
            createdAt: now,
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            revokedAt: null,
          },
        })
      ).rejects.toThrow();
      expect(await pgAdapter.getUserById(dupUid)).toBeNull();

      // 2. Concurrent brute-force row-locked (`FOR UPDATE`) verification test on PostgreSQL
      const pgBrute = await Promise.all(
        Array.from({ length: 7 }, () =>
          pgAdapter.consumeEmailVerificationAtomic({
            uid: studentUid,
            codeHash: "wrong_hash_0000",
            maxAttempts: 5,
          })
        )
      );
      expect(pgBrute.some((r) => r.outcome === "locked")).toBe(true);
      const lockedCred = await pgAdapter.getCredentialByUid(studentUid);
      expect(lockedCred?.verificationAttempts).toBe(5);
      expect(lockedCred?.verificationCodeHash).toBeNull();

      // Re-issue after backdating cooldown & verify atomically
      await pgAdapter.saveCredential({
        ...lockedCred!,
        lastVerificationSentAt: new Date(Date.now() - 70_000).toISOString(),
      });
      const reissued = await pgAdapter.issueResendVerificationAtomic({
        uid: studentUid,
        cooldownSeconds: 60,
        codeHash: "fresh_valid_hash",
        tokenHash: "fresh_token_hash",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      });
      expect(reissued.outcome).toBe("sent");

      const verified = await pgAdapter.consumeEmailVerificationAtomic({
        uid: studentUid,
        codeHash: "fresh_valid_hash",
        maxAttempts: 5,
      });
      expect(verified.outcome).toBe("verified");

      // 3. Teacher + Classroom + Enrollment relational FKs & student_count accuracy
      await pgAdapter.createUserWithCredentialAndSession({
        user: {
          uid: teacherUid,
          email: `${teacherUid}@devtest.unitest.local`,
          fullName: "Prof. Postgres Dev",
          role: "teacher",
          emailVerified: true,
          teacherVerified: true,
          teacherVerificationStatus: "verified",
          institution: "IIT Madras",
          academicLevel: "",
          department: "CSE",
          specialization: "Systems",
          shareProgressWithClassrooms: true,
          createdAt: now,
          updatedAt: now,
        },
        credential: {
          uid: teacherUid,
          emailNormalized: `${teacherUid}@devtest.unitest.local`,
          passwordHash: "scrypt$tch$hash",
          updatedAt: now,
        },
        session: {
          sid: `sess_${teacherUid}`,
          uid: teacherUid,
          provider: "server",
          createdAt: now,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          revokedAt: null,
        },
      });

      const clsId = `cls_pg_${Date.now()}`;
      createdClassroomIds.push(clsId);
      const code = `UT-${String(Date.now()).slice(-6)}`;
      await pgAdapter.createClassroom({
        id: clsId,
        name: "PostgreSQL ACID Verification Lab",
        subject: "Computer Science",
        academicLevel: "Undergraduate",
        description: "Dev branch test",
        enrollmentCode: code,
        teacherId: teacherUid,
        teacherName: "Prof. Postgres Dev",
        studentCount: 0,
        createdAt: now,
      });
      await pgAdapter.createEnrollment({
        id: `enr_pg_${Date.now()}`,
        classroomId: clsId,
        classroomName: "PostgreSQL ACID Verification Lab",
        subject: "Computer Science",
        teacherId: teacherUid,
        teacherName: "Prof. Postgres Dev",
        studentId: studentUid,
        studentName: "Postgres Dev Branch Student",
        studentEmail: `${studentUid}@devtest.unitest.local`,
        shareAssessments: true,
        joinedAt: now,
      });
      expect((await pgAdapter.getClassroomById(clsId))?.studentCount).toBe(1);

      // 4. Assessment, EvaluationLock, CompletedEvaluation ACID transaction & RateLimit
      const pgAssess: Assessment = {
        ...sampleAssessment,
        id: `assess_pg_${Date.now()}`,
        ownerUserId: studentUid,
      };
      await pgAdapter.saveStudentAssessment(studentUid, pgAssess);

      expect(
        await pgAdapter.acquireEvaluationLock({
          ownerUserId: studentUid,
          assessmentId: pgAssess.id,
          ttlSeconds: 60,
        })
      ).toBe(true);
      expect(
        await pgAdapter.acquireEvaluationLock({
          ownerUserId: studentUid,
          assessmentId: pgAssess.id,
          ttlSeconds: 60,
        })
      ).toBe(false);
      await pgAdapter.releaseEvaluationLock({
        ownerUserId: studentUid,
        assessmentId: pgAssess.id,
      });

      await pgAdapter.saveCompletedEvaluation({
        ownerUserId: studentUid,
        assessment: pgAssess,
        result: {
          ...sampleResult,
          id: `res_pg_${Date.now()}`,
          assessmentId: pgAssess.id,
          ownerUserId: studentUid,
        },
        masteryProfile: sampleResult.updatedMasteryProfile,
        revisionPlan: {
          id: `plan_pg_${Date.now()}`,
          userId: studentUid,
          assessmentId: pgAssess.id,
          assessmentTitle: pgAssess.title,
          subject: pgAssess.subject,
          overallDecision: "advance",
          rationale: "Mastered",
          activities: [],
          createdAt: now,
        },
      });

      const rl1 = await pgAdapter.consumeRateLimit({
        bucketKey: `rl_${studentUid}`,
        limit: 2,
        windowSeconds: 60,
      });
      const rl2 = await pgAdapter.consumeRateLimit({
        bucketKey: `rl_${studentUid}`,
        limit: 2,
        windowSeconds: 60,
      });
      const rl3 = await pgAdapter.consumeRateLimit({
        bucketKey: `rl_${studentUid}`,
        limit: 2,
        windowSeconds: 60,
      });
      expect(rl1.allowed).toBe(true);
      expect(rl2.allowed).toBe(true);
      expect(rl3.allowed).toBe(false);

      // 5. Persistence across adapter restarts (close Pool #1, instantiate fresh Pool #2)
      await pgAdapter.close();
      pgAdapter = new PostgresDatabaseAdapter(resolvedTestDbUrl!);
      expect(await pgAdapter.listStudentResults(studentUid)).toHaveLength(1);
      expect(await pgAdapter.getMasteryProfile(studentUid)).toHaveLength(1);
      expect(await pgAdapter.listRevisionPlans(studentUid)).toHaveLength(1);

      // 6. Scoped workspace deletion deletes assessments/results/mastery/plans while preserving user & enrollment
      const cleared = await pgAdapter.clearUserWorkspaceData(studentUid);
      expect(cleared.deletedAssessments).toBe(1);
      expect(cleared.deletedResults).toBe(1);
      expect(await pgAdapter.listStudentResults(studentUid)).toHaveLength(0);
      expect(await pgAdapter.getUserById(studentUid)).not.toBeNull();
      expect(await pgAdapter.listStudentEnrollments(studentUid)).toHaveLength(1);
    }, 30_000);

    it("completes end-to-end password reset, single-use token invalidation, and all-session revocation on PostgreSQL without sending external emails", async () => {
      process.env.DB_PROVIDER = "postgres";
      process.env.DATABASE_URL = resolvedTestDbUrl!;
      resetDatabaseAdapterCacheForTests();

      try {
        const resetEmailAddr = `pwreset_pg_${Date.now()}@devtest.unitest.local`;
        const signupSession = await registerUserAccount({
          fullName: "Postgres Password Reset User",
          email: resetEmailAddr,
          password: "InitialPassword123",
          role: "student",
        });
        createdUids.push(signupSession.user.uid);

        // Open a second concurrent browser session on PostgreSQL so we verify multi-session revocation
        const secondLoginSession = await authenticateUserLogin({
          email: resetEmailAddr,
          password: "InitialPassword123",
        });

        expect(
          (await resolveUserFromCookieValue(signupSession.sessionCookieValue))?.user.uid
        ).toBe(signupSession.user.uid);
        expect(
          (await resolveUserFromCookieValue(secondLoginSession.sessionCookieValue))?.user
            .uid
        ).toBe(signupSession.user.uid);

        // Initiate password reset (captured in memory via enableTestEmailCapture -> zero external SMTP calls)
        await initiatePasswordReset(resetEmailAddr);
        const resetMail = getCapturedTestEmails()
          .filter((e) => e.category === "password_reset" && e.to === resetEmailAddr)
          .pop()!;
        expect(resetMail).toBeDefined();
        const rawToken = decodeURIComponent(
          resetMail.text.match(/token=([A-Za-z0-9_-]+)/)![1]!
        );

        const checkToken = (token: string) => resetPasswordPost(
          new Request("http://localhost:3000/api/auth/reset-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "validate", email: resetEmailAddr, token }),
          })
        );
        const checkValidRes = await checkToken(rawToken);
        expect((await checkValidRes.json()).valid).toBe(true);

        const checkTamperedRes = await checkToken(`${rawToken}bad`);
        expect((await checkTamperedRes.json()).valid).toBe(false);

        // 2. Execute password change via POST /api/auth/reset-password
        const resetPostRes = await resetPasswordPost(
          new Request("http://localhost:3000/api/auth/reset-password", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "http://localhost:3000",
            },
            body: JSON.stringify({
              email: resetEmailAddr,
              token: rawToken,
              newPassword: "UpdatedPostgresPass456",
            }),
          })
        );
        expect(resetPostRes.status).toBe(200);

        // Verify single-use token invalidation through validation, replay, and stored state.
        const checkAfterUseRes = await checkToken(rawToken);
        expect((await checkAfterUseRes.json()).valid).toBe(false);

        const replayPostRes = await resetPasswordPost(
          new Request("http://localhost:3000/api/auth/reset-password", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "http://localhost:3000",
            },
            body: JSON.stringify({
              email: resetEmailAddr,
              token: rawToken,
              newPassword: "ReplayAttemptPass789",
            }),
          })
        );
        expect(replayPostRes.status).toBe(400);
        expect((await replayPostRes.json()).code).toBe("INVALID_RESET_TOKEN");

        const credAfterReset = await pgAdapter.getCredentialByUid(
          signupSession.user.uid
        );
        expect(credAfterReset?.resetTokenHash).toBeNull();
        expect(credAfterReset?.resetTokenExpiresAt).toBeNull();

        // 4. Verify BOTH prior sessions were invalidated in PostgreSQL
        expect(
          await resolveUserFromCookieValue(signupSession.sessionCookieValue)
        ).toBeNull();
        expect(
          await resolveUserFromCookieValue(secondLoginSession.sessionCookieValue)
        ).toBeNull();

        mockedCookieHeaderValue = signupSession.sessionCookieValue;
        const meWithRevokedCookie = await (await meGet()).json();
        expect(meWithRevokedCookie.user).toBeNull();

        // 5. Verify old password fails and new password succeeds on PostgreSQL
        await expect(
          authenticateUserLogin({
            email: resetEmailAddr,
            password: "InitialPassword123",
          })
        ).rejects.toThrow("Invalid email address or password");

        const freshLogin = await authenticateUserLogin({
          email: resetEmailAddr,
          password: "UpdatedPostgresPass456",
        });
        expect(freshLogin.user.uid).toBe(signupSession.user.uid);

        // 6. Verify authenticated password rotation (POST /api/auth/change-password) revokes prior session & issues rotated cookie
        mockedCookieHeaderValue = freshLogin.sessionCookieValue;
        const rotateRes = await changePasswordPost(
          new Request("http://localhost:3000/api/auth/change-password", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "http://localhost:3000",
            },
            body: JSON.stringify({
              currentPassword: "UpdatedPostgresPass456",
              newPassword: "RotatedPostgresPass789",
            }),
          })
        );
        expect(rotateRes.status).toBe(200);
        const rotatedSetCookie = rotateRes.headers.get("set-cookie") ?? "";
        const rotatedValMatch = rotatedSetCookie.match(/unitest_session=([^;]+)/);
        expect(rotatedValMatch?.[1]).toBeTruthy();

        expect(
          await resolveUserFromCookieValue(freshLogin.sessionCookieValue)
        ).toBeNull();
        expect(
          (await resolveUserFromCookieValue(rotatedValMatch![1]!))?.user.uid
        ).toBe(signupSession.user.uid);
      } finally {
        delete process.env.DATABASE_URL;
        process.env.DB_PROVIDER = "local";
        resetDatabaseAdapterCacheForTests();
      }
    }, 30_000);
  }
);
