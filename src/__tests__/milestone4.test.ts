import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { validateAnswerAttachmentCandidate } from "@/lib/assessments/attachment-validation";
import {
  approveTeacherAccount,
  authenticateUserLogin,
  changeAuthenticatedPassword,
  completePasswordReset,
  initiatePasswordReset,
  registerUserAccount,
  resendVerificationEmail,
  resolveUserFromCookieValue,
  validatePasswordResetToken,
  verifyEmailOwnership,
} from "@/lib/auth/service";
import { createClassroomForTeacher } from "@/lib/classrooms/service";
import {
  flushDatabaseWritesForTests,
  getDatabaseAdapter,
  resetDatabaseAdapterCacheForTests,
} from "@/lib/db/adapter";
import {
  disableTestEmailCapture,
  enableTestEmailCapture,
  getCapturedTestEmails,
} from "@/lib/email/service";
import { workspaceRepository } from "@/lib/storage/repository";
import type { Assessment, AssessmentResult } from "@/lib/schemas";

const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), "unitest-m4-test-"));
const testDbFile = path.join(tmpDbDir, "test-m4-db.json");

beforeEach(() => {
  process.env.AUTH_PROVIDER = "server";
  process.env.DB_PROVIDER = "local";
  process.env.UNITEST_LOCAL_DB_PATH = testDbFile;
  process.env.SESSION_SECRET = "unitest_m4_test_secret_32_bytes_minimum_key_77";
  process.env.TEACHER_APPROVAL_CODE = "FACULTY-AUTH-2026";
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

describe("Milestone 4 — Phase A: Answer Attachment Validation & Retry Evaluation Lifecycle", () => {
  it("immediately rejects unsupported MIME types, empty files, and oversized files before entering assessment state", () => {
    const pdfAttempt = validateAnswerAttachmentCandidate({
      fileName: "lecture_notes.pdf",
      mimeType: "application/pdf",
      sizeBytes: 240_000,
    });
    expect(pdfAttempt.valid).toBe(false);
    expect(pdfAttempt.error).toContain("PNG, JPEG, or WebP");

    const docxAttempt = validateAnswerAttachmentCandidate({
      fileName: "solution.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sizeBytes: 55_000,
    });
    expect(docxAttempt.valid).toBe(false);

    const emptyImage = validateAnswerAttachmentCandidate({
      fileName: "empty.png",
      mimeType: "image/png",
      sizeBytes: 0,
    });
    expect(emptyImage.valid).toBe(false);
    expect(emptyImage.error).toContain("empty");

    const oversizedImage = validateAnswerAttachmentCandidate({
      fileName: "high_res_scan.png",
      mimeType: "image/png",
      sizeBytes: 11 * 1024 * 1024,
    });
    expect(oversizedImage.valid).toBe(false);
    expect(oversizedImage.error).toContain("10,485,760 bytes");

    const validPng = validateAnswerAttachmentCandidate({
      fileName: "handwritten_derivation.png",
      mimeType: "image/png",
      sizeBytes: 420_000,
    });
    expect(validPng).toEqual({ valid: true });

    const validWebp = validateAnswerAttachmentCandidate({
      fileName: "diagram.webp",
      mimeType: "image/webp",
      sizeBytes: 180_000,
    });
    expect(validWebp).toEqual({ valid: true });
  });

  it("preserves evaluation_failed attempts for safe single retry without creating duplicate results", async () => {
    const student = (
      await registerUserAccount({
        fullName: "Spark Learner",
        email: "spark.learner@education.invalid",
        password: "SparkPassword123",
        role: "student",
      })
    ).user;
    const wsKey = `user:${student.uid}`;

    const assessment: Assessment = {
      id: "assess_spark_1",
      title: "Apache Spark PySpark UDFs",
      subject: "Computer Science",
      academicLevel: "Undergraduate",
      mode: "student",
      lifecycleStatus: "in_progress",
      attemptNumber: 1,
      isPreview: false,
      sharedWithClassroom: true,
      createdAt: new Date().toISOString(),
      durationMinutes: 20,
      totalMarks: 5,
      materialSummary: "PySpark UDFs vs Vectorized UDFs",
      extractedConcepts: [],
      questions: [
        {
          id: "q1",
          type: "short_answer",
          questionText: "Compare Python UDFs and Arrow Vectorized UDFs.",
          options: [],
          correctAnswer: "",
          expectedAnswer: "Arrow batches reduce SerDe overhead.",
          explanation: "Vectorized UDFs use Apache Arrow columnar batches.",
          difficulty: "hard",
          bloomLevel: "analyze",
          topic: "PySpark",
          concept: "Vectorized UDFs",
          maxMarks: 5,
          rubric: [{ criterion: "SerDe overhead", maxPoints: 5, description: "Arrow" }],
          sourceReference: null,
          educatorApproved: false,
        },
      ],
      targetConcepts: ["Vectorized UDFs"],
      educatorApproved: false,
    };

    await workspaceRepository.saveAssessment(wsKey, assessment);

    // Simulate transient server evaluation failure
    await workspaceRepository.updateAssessmentLifecycle(
      wsKey,
      assessment.id,
      "evaluation_failed",
      { lastEvaluationError: "Upstream model timeout" }
    );

    const failedState = await workspaceRepository.getAssessment(wsKey, assessment.id);
    expect(failedState?.lifecycleStatus).toBe("evaluation_failed");
    expect(
      await workspaceRepository.findCompletedResultForAssessment(wsKey, assessment.id)
    ).toBeNull();

    // Retry evaluation succeeds and transitions attempt to completed
    const completedResult: AssessmentResult = {
      id: "res_spark_1",
      assessmentId: assessment.id,
      attemptNumber: 1,
      isPreview: false,
      sharedWithClassroom: true,
      assessmentTitle: assessment.title,
      subject: assessment.subject,
      academicLevel: assessment.academicLevel,
      mode: "student",
      submittedAt: new Date().toISOString(),
      durationTakenSeconds: 410,
      totalMarksAwarded: 4,
      totalMaxMarks: 5,
      percentage: 80,
      evaluations: [
        {
          questionId: "q1",
          marksAwarded: 4,
          maxMarks: 5,
          correctness: "correct",
          explanation: "Accurate Arrow comparison.",
          identifiedMisconception: null,
          relevantConcept: "Vectorized UDFs",
          topic: "PySpark",
          bloomLevel: "analyze",
          difficulty: "hard",
          recommendedRevision: "Review Grouped Map UDFs",
          constructiveFeedback: "Strong analysis.",
          studentResponse: "Arrow columnar batches avoid row-by-row pickle SerDe.",
        },
      ],
      unlockedQuestions: assessment.questions,
      strengths: ["Vectorized UDFs"],
      weaknesses: [],
      misconceptionsSummary: [],
      overallDecision: "advance",
      overallDecisionRationale: "High mastery demonstrated.",
      revisionPlan: [],
      conceptDeltas: [],
      bloomBreakdown: [],
      difficultyBreakdown: [],
      updatedMasteryProfile: [],
    };

    await workspaceRepository.saveEvaluationResult(
      wsKey,
      assessment,
      completedResult,
      []
    );

    const existing = await workspaceRepository.findCompletedResultForAssessment(
      wsKey,
      assessment.id
    );
    expect(existing?.id).toBe("res_spark_1");

    const wsSnapshot = await workspaceRepository.getWorkspace(wsKey);
    expect(wsSnapshot.results).toHaveLength(1);
  });
});

describe("Milestone 4 — Phase B: Email Verification Security, Cooldowns, Brute-Force Lockout & Teacher Separation", () => {
  it("verifies email via link token (single-use), enforces 60s resend cooldown, and locks out after 5 wrong code tries", async () => {
    const signup = await registerUserAccount({
      fullName: "Meera Nair",
      email: "meera@student.invalid",
      password: "SecurePassword101",
      role: "student",
    });

    // Ensure no raw verification code or token is ever exposed in service result
    expect(JSON.stringify(signup)).not.toContain("devVerificationCode");
    expect(signup.user.emailVerified).toBe(false);

    // Immediate resend within 60s cooldown must be rejected with 429
    await expect(resendVerificationEmail(signup.user.uid)).rejects.toThrow(
      "Please wait"
    );

    const sentEmail = getCapturedTestEmails().find(
      (e) => e.category === "verification" && e.to === "meera@student.invalid"
    );
    expect(sentEmail).toBeDefined();
    const realCode = sentEmail!.text.match(/Verification Code:\s*(\d{6})/)![1]!;

    // 5 wrong code attempts must lock & invalidate the active verification code
    const wrongCode = realCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) {
      await expect(
        verifyEmailOwnership({ uid: signup.user.uid, code: wrongCode })
      ).rejects.toThrow("Invalid verification code");
    }
    await expect(
      verifyEmailOwnership({ uid: signup.user.uid, code: wrongCode })
    ).rejects.toThrow("Too many invalid attempts");

    // Even the previously valid code must now fail because it was invalidated!
    await expect(
      verifyEmailOwnership({ uid: signup.user.uid, code: realCode })
    ).rejects.toThrow();

    // Simulate cooldown elapsed by backdating lastVerificationSentAt in DB, then resend & verify via link
    const db = getDatabaseAdapter();
    const cred = await db.getCredentialByUid(signup.user.uid);
    await db.saveCredential({
      ...cred!,
      lastVerificationSentAt: new Date(Date.now() - 65_000).toISOString(),
    });

    await resendVerificationEmail(signup.user.uid);
    const resentEmail = getCapturedTestEmails()
      .filter((e) => e.category === "verification" && e.to === "meera@student.invalid")
      .pop();
    const linkToken = decodeURIComponent(
      resentEmail!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!
    );

    const verifiedUser = await verifyEmailOwnership({
      email: "meera@student.invalid",
      token: linkToken,
    });
    expect(verifiedUser.emailVerified).toBe(true);

    // Confirm credential hashes were wiped (single-use) and flushed cleanly to disk
    const clearedCred = await db.getCredentialByUid(signup.user.uid);
    expect(clearedCred?.verificationCodeHash).toBeNull();
    expect(clearedCred?.verificationTokenHash).toBeNull();
    await flushDatabaseWritesForTests();
    expect(fs.existsSync(testDbFile)).toBe(true);
  });

  it("strictly separates Teacher email ownership verification from Educator authorization", async () => {
    const teacherSignup = await registerUserAccount({
      fullName: "Dr. Siddharth Iyer",
      email: "siyer@university.invalid",
      password: "FacultyPassword99",
      role: "teacher",
    });

    const emailMsg = getCapturedTestEmails().find(
      (e) => e.to === "siyer@university.invalid" && e.category === "verification"
    );
    const code = emailMsg!.text.match(/Verification Code:\s*(\d{6})/)![1]!;

    const afterEmailVerify = await verifyEmailOwnership({
      uid: teacherSignup.user.uid,
      code,
    });
    expect(afterEmailVerify.emailVerified).toBe(true);
    expect(afterEmailVerify.teacherVerified).toBe(false);

    // Email-verified teacher STILL cannot create classrooms or view student records
    await expect(
      createClassroomForTeacher(afterEmailVerify, {
        name: "CS405 Distributed Systems",
        subject: "Computer Science",
      })
    ).rejects.toThrow("verify your educator account");

    // Wrong approval code fails with 403
    await expect(
      approveTeacherAccount({
        uid: teacherSignup.user.uid,
        approvalCode: "WRONG-CODE",
      })
    ).rejects.toThrow("Invalid institutional educator approval code");

    // Correct institutional code grants educator authorization
    const authorized = await approveTeacherAccount({
      uid: teacherSignup.user.uid,
      approvalCode: "FACULTY-AUTH-2026",
    });
    expect(authorized.teacherVerified).toBe(true);
  });
});

describe("Milestone 4 — Secure Password Recovery & Authenticated Password Rotation", () => {
  it("prevents account enumeration, enforces single-use reset tokens, and sends confirmation emails", async () => {
    // Unknown email returns identical generic structure without throwing
    const unknownRes = await initiatePasswordReset("nobody@nonexistent.invalid");
    expect(unknownRes.ok).toBe(true);
    expect("devResetToken" in unknownRes).toBe(false);

    const userSignup = await registerUserAccount({
      fullName: "Devika Kulkarni",
      email: "devika@education.invalid",
      password: "OriginalPassword11",
      role: "student",
    });

    await initiatePasswordReset("devika@education.invalid");
    const recoveryMail = getCapturedTestEmails().find(
      (e) => e.category === "password_reset" && e.to === "devika@education.invalid"
    );
    expect(recoveryMail).toBeDefined();
    const token = decodeURIComponent(
      recoveryMail!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!
    );

    expect(
      await validatePasswordResetToken({ email: "devika@education.invalid", token })
    ).toBe(true);
    expect(
      await validatePasswordResetToken({
        email: "devika@education.invalid",
        token: `${token}tampered`,
      })
    ).toBe(false);

    await completePasswordReset({
      email: "devika@education.invalid",
      token,
      newPassword: "ResetPassword222",
    });

    // Token must be rejected on second use (single-use)
    expect(
      await validatePasswordResetToken({ email: "devika@education.invalid", token })
    ).toBe(false);
    await expect(
      completePasswordReset({
        email: "devika@education.invalid",
        token,
        newPassword: "AnotherPassword333",
      })
    ).rejects.toThrow("invalid, expired, or has already been used");

    // Password-change confirmation email must have been dispatched
    const confirmMail = getCapturedTestEmails().find(
      (e) => e.category === "password_changed" && e.to === "devika@education.invalid"
    );
    expect(confirmMail).toBeDefined();

    // Test authenticated password rotation from Settings
    const loginSession = await authenticateUserLogin({
      email: "devika@education.invalid",
      password: "ResetPassword222",
    });

    await expect(
      changeAuthenticatedPassword({
        uid: userSignup.user.uid,
        currentPassword: "WrongCurrentPassword9",
        newPassword: "RotatedPassword444",
      })
    ).rejects.toThrow("current password is incorrect");

    const rotated = await changeAuthenticatedPassword({
      uid: userSignup.user.uid,
      currentPassword: "ResetPassword222",
      newPassword: "RotatedPassword444",
    });

    // Previous session cookie is revoked; new rotated session cookie is valid!
    expect(
      await resolveUserFromCookieValue(loginSession.sessionCookieValue)
    ).toBeNull();
    const activeResolved = await resolveUserFromCookieValue(
      rotated.sessionCookieValue
    );
    expect(activeResolved?.user.uid).toBe(userSignup.user.uid);
  });
});
