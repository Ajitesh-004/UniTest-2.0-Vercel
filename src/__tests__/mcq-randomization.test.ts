import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as adaptive } from "@/app/api/adaptive/next/route";
import { POST as generate } from "@/app/api/assessments/generate/route";
import { POST as evaluate } from "@/app/api/assessments/evaluate/route";
import { POST as preview } from "@/app/api/assessments/preview-student/route";
import { POST as retake } from "@/app/api/assessments/retake/route";
import { GET as workspace, PUT as updateWorkspace } from "@/app/api/workspace/route";
import { McqResultAnswers } from "@/components/assessment/McqResultAnswers";
import { PaperPrintView } from "@/components/assessment/PaperPrintView";
import { GEMINI_CONFIG } from "@/config";
import { createClassroomForTeacher, getAuthorizedClassroomAnalytics, joinClassroomWithCode, setClassroomConsent } from "@/lib/classrooms/service";
import { flushDatabaseWritesForTests, getDatabaseAdapter, resetDatabaseAdapterCacheForTests } from "@/lib/db/adapter";
import { validateEditedMcq } from "@/lib/evaluation/mcq";
import { getMcqAnswerDisplay } from "@/lib/evaluation/mcq-display";
import { evaluateObjectiveQuestion } from "@/lib/evaluation/objective";
import { finalizeGeneratedMcq } from "@/lib/gemini/mcq";
import { generateAssessmentWithGemini, regenerateSingleQuestionWithGemini } from "@/lib/gemini/question-generator";
import { matchRubricToQuestionMarks } from "@/lib/evaluation/rubric-marks";
import { registerExtractedConcepts } from "@/lib/mastery/engine";
import { AssessmentSchema, GenerationRequestSchema, UserProfileSchema, type Assessment, type AssessmentResult, type Question } from "@/lib/schemas";
import { sealServerPayload, unsealServerPayload } from "@/lib/security";
import { SYNTHETIC_PDF, SYNTHETIC_PNG } from "./upload-fixtures";

const stubs = vi.hoisted(() => ({
  generateContent: vi.fn(),
  randomInt: vi.fn(() => 0),
  user: { uid: "mcq-fixture-user", role: "student", emailVerified: true, shareProgressWithClassrooms: false },
  assessments: new Map<string, string>(),
  saveEvaluationResult: vi.fn(),
  updateAssessmentLifecycle: vi.fn(),
  releaseEvaluationLock: vi.fn(),
  rateLimit: vi.fn(),
  workspaceDelayMs: 0,
}));

vi.mock("node:crypto", async (load) => ({
  ...await load<typeof import("node:crypto")>(),
  randomInt: stubs.randomInt,
}));
vi.mock("@google/genai", async (load) => ({
  ...await load<typeof import("@google/genai")>(),
  GoogleGenAI: class {
    models = { generateContent: stubs.generateContent };
  },
}));
vi.mock("@/lib/auth/service", async (load) => {
  const actual = await load<typeof import("@/lib/auth/service")>();
  const requireUser = async (roles?: string[]) => {
    if (roles && !roles.includes(stubs.user.role)) throw new actual.AuthError("Forbidden role", 403);
    return stubs.user;
  };
  return { ...actual, requireAuthenticatedUser: requireUser, requireVerifiedUser: requireUser };
});
vi.mock("@/lib/security", async (load) => ({
  ...await load<typeof import("@/lib/security")>(),
  enforceDistributedRateLimit: stubs.rateLimit,
}));
vi.mock("@/lib/session", () => ({
  getClientRateKey: async () => "mock-rate-key",
  getOrCreateWorkspaceId: async () => ({ workspaceId: `user:${stubs.user.uid}`, isNew: false, user: stubs.user }),
}));
vi.mock("@/lib/storage/repository", () => ({
  workspaceRepository: {
    saveAssessment: async (_workspaceId: string, assessment: Assessment) => {
      stubs.assessments.set(assessment.id, JSON.stringify(assessment));
    },
    getWorkspace: async (workspaceId: string) => {
      if (stubs.workspaceDelayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, stubs.workspaceDelayMs));
      }
      return {
        assessments: [...stubs.assessments.values()].map(value => JSON.parse(value) as Assessment)
          .filter(assessment => workspaceId === `user:${assessment.ownerUserId}`),
        results: stubs.saveEvaluationResult.mock.calls
          .filter(([owner]) => owner === workspaceId)
          .map(([, , result]) => result as AssessmentResult),
        masteryProfile: [],
      };
    },
    getAssessment: async (workspaceId: string, id: string) => {
      const value = stubs.assessments.get(id);
      const assessment = value ? JSON.parse(value) as Assessment : null;
      return assessment && workspaceId === `user:${assessment.ownerUserId}` ? assessment : null;
    },
    persistWorkspace: async () => {},
    acquireEvaluationLock: async () => true,
    releaseEvaluationLock: stubs.releaseEvaluationLock,
    findCompletedResultForAssessment: async () => null,
    updateAssessmentLifecycle: stubs.updateAssessmentLifecycle,
    saveEvaluationResult: stubs.saveEvaluationResult,
  },
}));

const mcq: Question = {
  id: "q-mcq",
  type: "mcq",
  questionText: "Which planet is closest to the Sun?",
  options: ["Mercury", "Venus", "Earth", "Mars"],
  correctAnswer: "Mercury",
  expectedAnswer: "Mercury is the closest planet to the Sun.",
  explanation: "Mercury orbits closer to the Sun than the other planets.",
  difficulty: "easy",
  bloomLevel: "remember",
  topic: "Solar System",
  concept: "Inner planets",
  maxMarks: 1,
  rubric: [{ criterion: "Planet selection", maxPoints: 1, description: "Select Mercury." }],
  sourceReference: null,
  educatorApproved: false,
};
const shortAnswer: Question = {
  ...mcq,
  id: "q-short",
  type: "short_answer",
  questionText: "Describe why Earth has seasons.",
  options: [],
  correctAnswer: "Axial tilt.",
  expectedAnswer: "Earth's axial tilt changes the angle of sunlight during its orbit.",
  explanation: "The tilt changes the daylight angle and duration.",
  maxMarks: 3,
  rubric: [{ criterion: "Explain axial tilt", maxPoints: 3, description: "Connect tilt to sunlight." }],
};
const application: Question = {
  ...shortAnswer,
  id: "q-application",
  type: "application",
  questionText: "Predict the effect of axial tilt on daylight at the poles.",
  maxMarks: 4,
  rubric: [{ criterion: "Apply axial tilt", maxPoints: 4, description: "Connect tilt to polar daylight." }],
};
const synthesis = { strengths: [], weaknesses: [], misconceptionsSummary: [], revisionPlan: [] };
const post = (body: unknown, signal?: AbortSignal) => new Request("http://localhost:3000/api/assessments", {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
  body: JSON.stringify(body),
  signal,
});
const baseRequest = {
  subject: "Science",
  academicLevel: "Grade 5",
  topic: "Solar System",
  questionCount: 2,
  questionTypes: ["mcq" as const],
};

function assessmentResponse(questions: Question[]) {
  return { text: JSON.stringify({
    title: "Solar System Practice",
    subject: "Science",
    materialSummary: "The inner planets orbit close to the Sun.",
    concepts: [{ name: "Inner planets", topic: "Solar System", description: "The planets closest to the Sun.", importance: "core" }],
    questions,
  }) };
}

function mockAssessment(questions: Question[] = [mcq, mcq]) {
  stubs.generateContent.mockResolvedValueOnce(assessmentResponse(questions));
}

function grade(question: Question, responseText: string) {
  return evaluateObjectiveQuestion(question, { questionId: question.id, responseText });
}

function renderResultAnswer(result: AssessmentResult, index: number) {
  const evaluation = result.evaluations[index]!;
  const question = result.unlockedQuestions.find(item => item.id === evaluation.questionId)!;
  return renderToStaticMarkup(createElement(McqResultAnswers, { question, evaluation }));
}

function expectRedacted(question: object) {
  for (const field of ["correctAnswer", "expectedAnswer", "explanation", "rubric"]) {
    expect(question).not.toHaveProperty(field);
  }
}

beforeEach(() => {
  stubs.generateContent.mockReset();
  stubs.randomInt.mockClear();
  stubs.assessments.clear();
  stubs.saveEvaluationResult.mockClear();
  stubs.updateAssessmentLifecycle.mockClear();
  stubs.releaseEvaluationLock.mockClear();
  stubs.workspaceDelayMs = 0;
  stubs.user.role = "student";
  stubs.user.uid = "mcq-fixture-user";
  stubs.rateLimit.mockReset().mockResolvedValue({ allowed: true });
  vi.stubEnv("GEMINI_API_KEY", "mock-mcq-api-key");
  vi.stubEnv("SESSION_SECRET", "mock-mcq-session-secret-for-vault");
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Generated MCQ finalization", () => {
  it("enumerates every Fisher–Yates permutation from an original option A key", () => {
    const counts = [0, 0, 0, 0];
    const permutations = new Set<string>();
    for (let fourth = 0; fourth < 4; fourth++) {
      for (let third = 0; third < 3; third++) {
        for (let second = 0; second < 2; second++) {
          const draws = [fourth, third, second];
          const shuffled = finalizeGeneratedMcq({ ...mcq, correctAnswer: "A" }, () => draws.shift()!);
          const correctIndex = shuffled.options.indexOf(shuffled.correctAnswer);
          counts[correctIndex] = counts[correctIndex]! + 1;
          permutations.add(shuffled.options.join("|"));
          expect(shuffled.correctAnswer).toBe("Mercury");
          expect([...shuffled.options].sort()).toEqual([...mcq.options].sort());
        }
      }
    }
    expect(permutations.size).toBe(24);
    expect(counts.every(count => count > 0)).toBe(true);
    expect(mcq.options[0]).toBe("Mercury");
  });

  it.each([2, 3, 4, 5])("supports %i choices and grades their final display letters", (count) => {
    const options = [...mcq.options, "Jupiter"].slice(0, count);
    const item = finalizeGeneratedMcq({ ...mcq, options }, () => 0);
    expect(item.options[count - 1]).toBe("Mercury");
    expect(grade(item, item.options[count - 1]!).marksAwarded).toBe(mcq.maxMarks);
    expect(grade(item, String.fromCharCode(64 + count)).marksAwarded).toBe(mcq.maxMarks);
    expect(grade(item, item.options[0]!).marksAwarded).toBe(0);
    expect(grade(item, "A").marksAwarded).toBe(0);
  });

  it.each([
    { options: ["Mercury", "Venus", " mercury  ", "Mars"] },
    { options: ["A) Mercury", "B) Venus", "C) mercury", "D) Mars"] },
    { options: ["Mercury", " ", "Earth", "Mars"] },
    { options: ["Mercury"] },
    { correctAnswer: "Jupiter" },
    { correctAnswer: "E" },
    { correctAnswer: "A) Venus" },
  ])("rejects malformed options or an invalid answer key (%#)", (broken) => {
    expect(() => finalizeGeneratedMcq({ ...mcq, ...broken }, () => 0)).toThrow("invalid multiple-choice");
  });

  it("normalizes sequential labels and retains their semantic answer when shuffling", () => {
    const item = finalizeGeneratedMcq({
      ...mcq,
      options: ["A) Mercury", "B. Venus", "(C) Earth", "D) Mars"],
      correctAnswer: "A) Mercury",
    }, () => 0);
    expect(item.options).toEqual(["Venus", "Earth", "Mars", "Mercury"]);
    expect(item.correctAnswer).toBe("Mercury");
  });

  it.each([
    { options: ["Mercury", "None of the above", "Earth", "Mars"] },
    { options: ["Mercury", "Venus", "All of the above", "Mars"] },
    { options: ["Mercury", "Venus", "Both a and b", "Mars"] },
    { options: ["Mercury", "Venus", "Options A and C", "Mars"] },
    { options: ["Mercury", "Venus", "The previous option", "Mars"] },
    { questionText: "Which property does the first option illustrate?" },
    { explanation: "A is the correct answer because it has the shortest orbit." },
    { expectedAnswer: "The answer is A." },
    { expectedAnswer: "A" },
    { rubric: [{ criterion: "Select option A.", maxPoints: 1, description: "Mercury." }] },
  ])("preserves original order when any field depends on positions (%#)", (dependent) => {
    const original = { ...mcq, ...dependent };
    const draw = vi.fn(() => 0);
    const finalized = finalizeGeneratedMcq(original, draw);
    expect(finalized.options).toEqual(original.options);
    expect(finalized.explanation).toBe(original.explanation);
    expect(draw).not.toHaveBeenCalled();
  });

  it("preserves literal answer text that resembles an option prefix", () => {
    const item = finalizeGeneratedMcq({
      ...mcq, options: ["A photon", "An electron"], correctAnswer: "A photon",
    }, () => 0);
    expect(grade(item, "A photon").marksAwarded).toBe(1);
    expect(grade(item, "A").marksAwarded).toBe(0);
    expect(grade(item, "A) A photon").marksAwarded).toBe(0);
  });
});

describe("Mocked assessment workflows", () => {
  it("binds classroom grading, retry, and retake to the original consent and ignores client overrides", async () => {
    const directory = mkdtempSync(join(tmpdir(), "unitest-classroom-context-"));
    const file = join(directory, "classroom-fixture.json");
    vi.stubEnv("DB_PROVIDER", "local");
    vi.stubEnv("UNITEST_LOCAL_DB_PATH", file);
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("K_SERVICE", "");
    try {
      const db = getDatabaseAdapter();
      const now = new Date().toISOString();
      const teacher = UserProfileSchema.parse({ uid: "fixture-teacher", fullName: "Fixture Teacher", email: "teacher@example.invalid",
        role: "teacher", emailVerified: true, createdAt: now, updatedAt: now });
      const student = UserProfileSchema.parse({ ...stubs.user, fullName: "Fixture Student", email: "student@example.invalid",
        createdAt: now, updatedAt: now });
      await db.saveUser(teacher);
      await db.saveUser(student);
      const room = await createClassroomForTeacher(teacher, { name: "Fixture class", subject: "Science" });
      const other = await createClassroomForTeacher(teacher, { name: "Other class", subject: "Science" });
      const enrollment = await joinClassroomWithCode(student, { classroomId: room.id, enrollmentCode: room.enrollmentCode, confirmed: true });
      const choice = { classroomId: room.id, enrollmentId: enrollment.id, expectedConsentId: null, granted: true, policyVersion: 1 };
      expect((await generate(post({ ...baseRequest, classroomId: room.id }))).status).toBe(403);
      expect((await generate(post({ ...baseRequest, classroomId: other.id, enrollmentId: enrollment.id }))).status).toBe(404);
      expect(stubs.generateContent).not.toHaveBeenCalled();
      const granted = await setClassroomConsent(student, choice);

      mockAssessment();
      const generated = await generate(post({ ...baseRequest, classroomId: room.id,
        classroomContext: { classroomId: other.id, enrollmentId: "spoofed" }, sharedWithClassroom: false }));
      expect(generated.status).toBe(200);
      const { assessment } = await generated.json();
      expect(assessment.classroomContext).toEqual({ classroomId: room.id, teacherId: teacher.uid,
        enrollmentId: enrollment.id, consentId: granted.consent!.id });
      expectRedacted(assessment.questions[0]);
      const submitted = { assessmentId: assessment.id, sealedGradingVault: assessment.sealedGradingVault,
        answers: [], classroomId: other.id, classroomContext: { classroomId: other.id }, sharedWithClassroom: false };
      stubs.generateContent.mockResolvedValueOnce({ text: JSON.stringify(synthesis) });
      const evaluated = await evaluate(post(submitted));
      expect(evaluated.status).toBe(200);
      const { result } = await evaluated.json();
      expect(result.classroomContext).toEqual(assessment.classroomContext);
      expect(result.sharedWithClassroom).toBe(true);
      const { workspaceRepository: persisted } = await vi.importActual<typeof import("@/lib/storage/repository")>("@/lib/storage/repository");
      await persisted.saveEvaluationResult(`user:${student.uid}`, AssessmentSchema.parse(JSON.parse(stubs.assessments.get(assessment.id)!)),
        result, result.updatedMasteryProfile);
      expect((await getAuthorizedClassroomAnalytics(teacher, room.id)).summary.totalSharedCompletions).toBe(1);
      expect((await getAuthorizedClassroomAnalytics(teacher, other.id)).summary.totalSharedCompletions).toBe(0);

      const withdrawn = await setClassroomConsent(student, { ...choice, granted: false, expectedConsentId: granted.consent!.id });
      await setClassroomConsent(student, { ...choice, expectedConsentId: withdrawn.consent!.id });
      const repeated = await retake(post({ ...submitted, enrollmentId: "replacement" }));
      expect(repeated.status).toBe(200);
      const { assessment: attempt } = await repeated.json();
      expect(attempt.classroomContext).toEqual(assessment.classroomContext);
      stubs.generateContent.mockResolvedValueOnce({ text: JSON.stringify(synthesis) });
      const evaluatedRetake = await evaluate(post({ ...submitted, assessmentId: attempt.id, sealedGradingVault: attempt.sealedGradingVault }));
      expect(evaluatedRetake.status).toBe(200);
      const { result: retakeResult } = await evaluatedRetake.json();
      expect(retakeResult.classroomContext).toEqual(assessment.classroomContext);
      await persisted.saveEvaluationResult(`user:${student.uid}`, AssessmentSchema.parse(JSON.parse(stubs.assessments.get(attempt.id)!)),
        retakeResult, retakeResult.updatedMasteryProfile);
      stubs.assessments.delete(assessment.id);
      stubs.generateContent.mockResolvedValueOnce({ text: JSON.stringify(synthesis) });
      const retried = await evaluate(post({ ...submitted, sharedWithClassroom: true }));
      expect(retried.status).toBe(200);
      expect((await retried.json()).result.classroomContext).toEqual(assessment.classroomContext);
      expect((await getAuthorizedClassroomAnalytics(teacher, room.id)).summary.totalSharedCompletions).toBe(0);

      mockAssessment();
      const privateGenerated = await generate(post({ ...baseRequest, sharedWithClassroom: true,
        classroomContext: assessment.classroomContext }));
      const { assessment: privateAttempt } = await privateGenerated.json();
      expect(privateAttempt.classroomContext).toBeUndefined();
      stubs.generateContent.mockResolvedValueOnce({ text: JSON.stringify(synthesis) });
      const evaluatedPrivate = await evaluate(post({ ...submitted, assessmentId: privateAttempt.id, sealedGradingVault: privateAttempt.sealedGradingVault,
        sharedWithClassroom: true }));
      expect(evaluatedPrivate.status).toBe(200);
      expect((await evaluatedPrivate.json()).result).toMatchObject({ sharedWithClassroom: false });
    } finally {
      await flushDatabaseWritesForTests();
      resetDatabaseAdapterCacheForTests();
      rmSync(file, { force: true });
      rmdirSync(directory);
    }
  });

  it("rejects a foreign vault, mismatched assessment id, and student preview before grading", async () => {
    mockAssessment();
    const created = await generate(post(baseRequest));
    const { assessment: payload } = await created.json();
    expectRedacted(payload.questions[0]);
    stubs.generateContent.mockReset();

    expect((await evaluate(post({ assessmentId: payload.id, isPreview: true, answers: [] }))).status).toBe(403);
    expect((await evaluate(post({
      assessmentId: "different-attempt", sealedGradingVault: payload.sealedGradingVault, answers: [],
    }))).status).toBe(404);
    expect((await retake(post({ assessmentId: payload.id, sealedGradingVault: payload.sealedGradingVault }))).status).toBe(404);

    const full = AssessmentSchema.parse(unsealServerPayload(payload.sealedGradingVault));
    const finishedVault = sealServerPayload({ ...full, lifecycleStatus: "completed" });
    stubs.user.uid = "another-student";
    expect((await evaluate(post({ assessmentId: payload.id, sealedGradingVault: payload.sealedGradingVault, answers: [] }))).status).toBe(404);
    expect((await retake(post({ assessmentId: payload.id, sealedGradingVault: finishedVault }))).status).toBe(404);
    expect((await (await workspace()).json()).activeStudentAssessments).toEqual([]);
    expect(stubs.generateContent).not.toHaveBeenCalled();
    expect(stubs.saveEvaluationResult).not.toHaveBeenCalled();
  });

  it("protects educator previews and paper edits across accounts", async () => {
    stubs.user.role = "teacher";
    mockAssessment();
    const { assessment } = await (await generate(post({ ...baseRequest, mode: "educator" }))).json();
    const ownedPreview = await preview(post({ assessment }));
    expect(ownedPreview.status).toBe(200);
    const { assessment: lesson } = await ownedPreview.json();
    expectRedacted(lesson.questions[0]);
    stubs.generateContent.mockReset();

    stubs.user.uid = "another-educator";
    expect((await preview(post({ assessment }))).status).toBe(404);
    expect((await evaluate(post({
      assessmentId: lesson.id, sealedGradingVault: lesson.sealedGradingVault, isPreview: true, answers: [],
    }))).status).toBe(404);
    const overwrite = await updateWorkspace(new Request("http://localhost:3000/api/workspace", {
      method: "PUT", body: JSON.stringify({ educatorAssessment: assessment }),
    }));
    expect(overwrite.status).toBe(404);
    expect(stubs.generateContent).not.toHaveBeenCalled();

    stubs.user.role = "student";
    expect((await preview(post({ assessment }))).status).toBe(403);
  });

  it("uses one AI limit per account when the forwarded IP changes", async () => {
    stubs.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 3 });
    for (const ip of ["203.0.113.1", "203.0.113.2"]) {
      const response = await generate(new Request("http://localhost:3000/api/assessments", {
        method: "POST",
        body: JSON.stringify(baseRequest),
        headers: { "x-forwarded-for": ip },
      }));
      expect(response.status).toBe(429);
    }
    expect(stubs.rateLimit.mock.calls.map(([key]) => key)).toEqual([
      "ai_gen:mcq-fixture-user", "ai_gen:mcq-fixture-user",
    ]);
    expect(stubs.generateContent).not.toHaveBeenCalled();
  });

  it.each([
    { label: "student topic", mode: "student" },
    { label: "student PDF", mode: "student", mimeType: "application/pdf" },
    { label: "student image", mode: "student", mimeType: "image/png" },
    { label: "educator blueprint", mode: "educator" },
    { label: "educator PDF", mode: "educator", mimeType: "application/pdf" },
    { label: "adaptive", mode: "adaptive" },
  ])("shuffles every new eligible MCQ in the $label path", async ({ mode, mimeType }) => {
    const sourceReference = mimeType === "application/pdf" ? "Page 2" : null;
    mockAssessment([{ ...mcq, sourceReference }, mcq, shortAnswer]);
    const uploadedFile = mimeType
      ? {
          mimeType,
          fileName: "synthetic-source",
          base64Data: mimeType === "application/pdf" ? Buffer.from(SYNTHETIC_PDF).toString("base64") : SYNTHETIC_PNG,
        }
      : undefined;
    const { assessment } = await generateAssessmentWithGemini(GenerationRequestSchema.parse({
      ...baseRequest, mode, uploadedFile, questionCount: 3, questionTypes: ["mcq", "short_answer"],
      ...(mode === "educator" ? { examTitle: "Blueprint", difficultyFocus: "custom",
        difficultyDistribution: { easy: 2, medium: 1, hard: 0 } } : {}),
    }));
    expect(assessment.mode).toBe(mode);
    expect(assessment.questions).toHaveLength(3);
    expect(assessment.questions.map(question => question.type)).toEqual(["mcq", "mcq", "short_answer"]);
    expect(assessment.questions[0]?.sourceReference).toBe(sourceReference);
    for (const item of assessment.questions.slice(0, 2)) {
      expect(item.options).toEqual(["Venus", "Earth", "Mars", "Mercury"]);
      expect(item.correctAnswer).toBe("Mercury");
      expect(item.explanation).toBe(mcq.explanation);
      expect(item.bloomLevel).toBe("remember");
    }
    expect(assessment.questions[2]).toMatchObject({ type: "short_answer", options: [],
      correctAnswer: shortAnswer.correctAnswer, explanation: shortAnswer.explanation, maxMarks: 3 });
    expect(assessment.totalMarks).toBe(5);
    expect(stubs.randomInt).toHaveBeenCalledTimes(6);
    if (mimeType) {
      expect(stubs.generateContent.mock.calls[0]?.[0].contents[0].parts).toContainEqual({
        inlineData: { mimeType, data: uploadedFile?.base64Data },
      });
    }
  });

  it("stores the shuffled order once and uses it for the student payload, vault, refresh, and grading", async () => {
    mockAssessment();
    const response = await generate(post(baseRequest));
    expect(response.status).toBe(200);
    const payload = (await response.json()).assessment;
    const saved = AssessmentSchema.parse(JSON.parse(stubs.assessments.get(payload.id)!));
    const originalVault = AssessmentSchema.parse(unsealServerPayload(payload.sealedGradingVault));
    expect(originalVault.questions).toEqual(saved.questions);
    expect(payload.questions[0].options).toEqual(["Venus", "Earth", "Mars", "Mercury"]);
    expectRedacted(payload.questions[0]);

    const refreshed = (await (await workspace()).json()).activeStudentAssessments[0];
    expect(refreshed.questions).toEqual(payload.questions);
    expectRedacted(refreshed.questions[0]);
    expect(AssessmentSchema.parse(unsealServerPayload(refreshed.sealedGradingVault)).questions).toEqual(saved.questions);

    const [first, second] = refreshed.questions;
    stubs.generateContent.mockResolvedValueOnce({ text: JSON.stringify(synthesis) });
    const graded = await evaluate(post({ assessmentId: payload.id, sealedGradingVault: refreshed.sealedGradingVault,
      answers: [{ questionId: first.id, responseText: first.options[3] },
        { questionId: second.id, responseText: second.options[0] }] }));
    expect(graded.status).toBe(200);
    const { result } = await graded.json();
    expect(result.evaluations.map((row: { marksAwarded: number }) => row.marksAwarded)).toEqual([1, 0]);
    expect(result.evaluations[0].explanation).toBe(mcq.explanation);
    expect(result.unlockedQuestions).toEqual(saved.questions);
    expect(stubs.saveEvaluationResult).toHaveBeenCalledTimes(1);
    expect(renderResultAnswer(result, 0)).toContain("D. Mercury");
    expect(renderResultAnswer(result, 0)).toContain("Selected · Correct");
    const reloadedResult = (await (await workspace()).json()).results[0];
    expect(renderResultAnswer(reloadedResult, 1)).toBe(renderResultAnswer(result, 1));
    expect(renderResultAnswer(reloadedResult, 1)).toContain("Selected · Incorrect");

    const repeated = await retake(post({ assessmentId: payload.id, sealedGradingVault: payload.sealedGradingVault }));
    expect(repeated.status).toBe(200);
    const { assessment: newAttempt } = await repeated.json();
    expect(newAttempt.id).not.toBe(payload.id);
    expect(newAttempt.subject).toBe(saved.subject);
    expect(newAttempt.academicLevel).toBe(saved.academicLevel);
    expect(newAttempt.questions).toEqual(payload.questions);
    expectRedacted(newAttempt.questions[0]);
    expect(stubs.randomInt).toHaveBeenCalledTimes(6);

    stubs.generateContent.mockResolvedValueOnce({ text: JSON.stringify(synthesis) });
    const retakeGraded = await evaluate(post({
      assessmentId: newAttempt.id,
      sealedGradingVault: newAttempt.sealedGradingVault,
      answers: [{ questionId: first.id, responseText: "D" }],
    }));
    expect(retakeGraded.status).toBe(200);
    const { result: retakeResult } = await retakeGraded.json();
    expect(renderResultAnswer(retakeResult, 0)).toBe(renderResultAnswer(result, 0));
    expect(renderResultAnswer(retakeResult, 1)).toContain("No answer submitted");
    expect(renderResultAnswer(retakeResult, 1)).toContain("D. Mercury");
  });

  it("rejects mislabeled source files before generation or persistence", async () => {
    const response = await generate(post({
      ...baseRequest,
      uploadedFile: { fileName: "mismatch.pdf", mimeType: "application/pdf", base64Data: SYNTHETIC_PNG },
    }));
    expect(response.status).toBe(400);
    expect(stubs.generateContent).not.toHaveBeenCalled();
    expect(stubs.assessments.size).toBe(0);
  });

  it("rejects malformed and aggregate-oversized answer requests before grading or saving", async () => {
    vi.stubEnv("VERCEL", "1");
    const large = Buffer.alloc(2 * 1024 * 1024);
    Buffer.from(SYNTHETIC_PNG, "base64").copy(large);
    const image = { fileName: "diagram.png", mimeType: "image/png", base64Data: large.toString("base64") };
    const answers = [
      { questionId: "q1", responseText: "First solution", handwrittenImage: image },
      { questionId: "q2", responseText: "Second solution", handwrittenImage: image },
    ];
    expect((await evaluate(post({ assessmentId: "fixture", answers }))).status).toBe(413);
    expect((await evaluate(post({
      assessmentId: "fixture",
      answers: [{ ...answers[0], handwrittenImage: { ...image, base64Data: "AAAAAAAA" } }],
    }))).status).toBe(400);
    expect(stubs.generateContent).not.toHaveBeenCalled();
    expect(stubs.updateAssessmentLifecycle).not.toHaveBeenCalled();
    expect(stubs.saveEvaluationResult).not.toHaveBeenCalled();
    expect(stubs.releaseEvaluationLock).not.toHaveBeenCalled();
  });

  it("grades multiple handwritten answers with each original image sent once", async () => {
    vi.stubEnv("VERCEL", "1");
    mockAssessment([mcq, shortAnswer, application]);
    const response = await generate(post({
      ...baseRequest, questionCount: 3, questionTypes: ["mcq", "short_answer", "application"],
    }));
    expect(response.status).toBe(200);
    const { assessment } = await response.json();
    const subjectiveIds: string[] = assessment.questions.slice(1).map((question: Question) => question.id);
    const image = { fileName: "diagram.png", mimeType: "image/png", base64Data: SYNTHETIC_PNG };
    stubs.generateContent.mockReset();
    const misplaced = await evaluate(post({
      assessmentId: assessment.id,
      answers: [{ questionId: assessment.questions[0].id, responseText: "", handwrittenImage: image }],
    }));
    expect(misplaced.status).toBe(400);
    expect((await misplaced.json()).code).toBe("INVALID_ATTACHMENT");
    expect(stubs.generateContent).not.toHaveBeenCalled();
    expect(stubs.releaseEvaluationLock).not.toHaveBeenCalled();
    expect(stubs.updateAssessmentLifecycle).not.toHaveBeenCalled();

    stubs.generateContent
      .mockResolvedValueOnce({ text: JSON.stringify({
        evaluations: subjectiveIds.map((questionId) => ({
          questionId, marksAwarded: 2, correctness: "partial",
          explanation: "Some work is correct.", recommendedRevision: "Review the diagram.",
          constructiveFeedback: "Label each angle.", handwrittenTranscription: "Two angles.",
        })),
      }) })
      .mockResolvedValueOnce({ text: JSON.stringify(synthesis) });

    const answers = subjectiveIds.map((questionId) => ({ questionId, responseText: "", handwrittenImage: image }));
    const evaluated = await evaluate(post({ assessmentId: assessment.id, answers }));
    expect(evaluated.status).toBe(200);
    const parts = stubs.generateContent.mock.calls[0]?.[0].contents[0].parts;
    expect(parts.filter((part: { inlineData?: unknown }) => part.inlineData)).toEqual(
      subjectiveIds.map(() => ({ inlineData: { mimeType: image.mimeType, data: image.base64Data } }))
    );
    for (const id of subjectiveIds) {
      expect(parts).toContainEqual({ text: `Attached handwritten/diagram submission for Question ID "${id}":` });
    }
    expect(stubs.saveEvaluationResult).toHaveBeenCalledTimes(1);
    const { result } = await evaluated.json();
    expect(result.evaluations.slice(1).map((row: { marksAwarded: number }) => row.marksAwarded)).toEqual([2, 2]);
    expect(JSON.stringify(result)).not.toContain(SYNTHETIC_PNG);
  });

  it("round-trips shuffled options and their key through an isolated file database", async () => {
    const directory = mkdtempSync(join(tmpdir(), "unitest-mcq-"));
    const file = join(directory, "assessment-fixture.json");
    vi.stubEnv("DB_PROVIDER", "local");
    vi.stubEnv("UNITEST_LOCAL_DB_PATH", file);
    try {
      mockAssessment();
      const { assessment } = await generateAssessmentWithGemini(GenerationRequestSchema.parse(baseRequest));
      const adapter = getDatabaseAdapter();
      expect(adapter.providerName).toBe("local");
      await adapter.saveStudentAssessment(stubs.user.uid, assessment);
      await flushDatabaseWritesForTests();
      resetDatabaseAdapterCacheForTests();

      const reloaded = await getDatabaseAdapter().getStudentAssessment(stubs.user.uid, assessment.id);
      expect(reloaded?.questions).toEqual(assessment.questions);
      const question = reloaded!.questions[0]!;
      expect(grade(question, question.options[3]!).marksAwarded).toBe(1);
      expect(stubs.randomInt).toHaveBeenCalledTimes(6);
    } finally {
      resetDatabaseAdapterCacheForTests();
      rmSync(file, { force: true });
      rmdirSync(directory);
    }
  });

  it("keeps educator order for the student preview and grades using its sealed key", async () => {
    stubs.user.role = "teacher";
    mockAssessment();
    const generated = await generate(post({ ...baseRequest, mode: "educator" }));
    expect(generated.status).toBe(200);
    const paper = (await generated.json()).assessment;
    expect(paper.questions[0].correctAnswer).toBe("Mercury");
    const previewed = await preview(post({ assessment: paper }));
    expect(previewed.status).toBe(200);
    const { assessment } = await previewed.json();
    expect(assessment.questions[0].options).toEqual(paper.questions[0].options);
    expectRedacted(assessment.questions[0]);

    stubs.generateContent.mockResolvedValueOnce({ text: JSON.stringify(synthesis) });
    const graded = await evaluate(post({ assessmentId: assessment.id, isPreview: true,
      sealedGradingVault: assessment.sealedGradingVault,
      answers: [{ questionId: assessment.questions[0].id, responseText: assessment.questions[0].options[3] }] }));
    expect(graded.status).toBe(200);
    expect((await graded.json()).result.evaluations[0].marksAwarded).toBe(1);
    expect(stubs.saveEvaluationResult).not.toHaveBeenCalled();
    expect(stubs.randomInt).toHaveBeenCalledTimes(6);
  });

  it("returns a controlled error before persisting an invalid generated key", async () => {
    mockAssessment([{ ...mcq, correctAnswer: "Jupiter" }, mcq]);
    const response = await generate(post(baseRequest));
    expect(response.status).toBe(502);
    expect(stubs.assessments.size).toBe(0);
    expect(stubs.generateContent).toHaveBeenCalledTimes(1);
  });

  it("matches the rubric to assigned marks after generated marks are capped", async () => {
    stubs.user.role = "teacher";
    const oversized = { ...mcq, maxMarks: 5, rubric: [{ ...mcq.rubric[0]!, maxPoints: 5 }] };
    mockAssessment([oversized, oversized]);
    const generated = await generate(post({ ...baseRequest, mode: "educator" }));
    expect(generated.status).toBe(200);
    const { assessment } = await generated.json();
    expect(assessment.totalMarks).toBe(8);
    expect(assessment.questions[0]).toMatchObject({ maxMarks: 4, rubric: [{ maxPoints: 4 }] });
  });

  it("allocates a reduced edit across all criteria without exceeding the new marks", () => {
    const rubric = [5, 4, 3, 2, 1].map((maxPoints, index) => ({
      criterion: `Criterion ${index + 1}`, description: "Synthetic criterion", maxPoints,
    }));
    const edited = matchRubricToQuestionMarks({ maxMarks: 1, rubric });
    expect(edited.rubric.map(row => row.criterion)).toEqual(rubric.map(row => row.criterion));
    expect(edited.rubric.map(row => row.maxPoints)).toEqual([0.33, 0.27, 0.2, 0.13, 0.07]);
    expect(edited.rubric.reduce((sum, row) => sum + row.maxPoints, 0)).toBeCloseTo(1, 12);
    expect(matchRubricToQuestionMarks(edited)).toBe(edited);
    expect(rubric[0]?.maxPoints).toBe(5);
  });

  it("shuffles regenerated items and preserves their ID and assigned marks", async () => {
    stubs.generateContent.mockResolvedValueOnce({ text: JSON.stringify(mcq) });
    const { question } = await regenerateSingleQuestionWithGemini({
      subject: "Science", academicLevel: "Grade 5", materialSummary: "Inner planets.",
      currentQuestion: { ...mcq, maxMarks: 7 },
    });
    expect(question.id).toBe(mcq.id);
    expect(question.maxMarks).toBe(7);
    expect(question.rubric.reduce((sum, row) => sum + row.maxPoints, 0)).toBe(7);
    expect(question.options).toEqual(["Venus", "Earth", "Mars", "Mercury"]);
    expect(question.correctAnswer).toBe("Mercury");
    expect(getMcqAnswerDisplay(question.options, question.correctAnswer).label).toBe("D. Mercury");
    expect(stubs.generateContent.mock.calls[0]?.[0].contents[0].parts[0].text)
      .toContain("Academic Level: Grade 5");
    expect(stubs.generateContent.mock.calls[0]?.[0].contents[0].parts[0].text)
      .toContain("Subject: Science");
  });
});

describe("Required assessment generation metadata", () => {
  it.each([
    ["both omitted", {}, "Enter a subject."],
    ["subject omitted", { academicLevel: "High School" }, "Enter a subject."],
    ["education level omitted", { subject: "Science" }, "Select an education level."],
    ["null subject", { subject: null, academicLevel: "High School" }, "Enter a subject."],
    ["null education level", { subject: "Science", academicLevel: null }, "Select an education level."],
    ["empty subject", { subject: "", academicLevel: "High School" }, "Enter a subject."],
    ["empty education level", { subject: "Science", academicLevel: "" }, "Select an education level."],
    ["whitespace subject", { subject: "  ", academicLevel: "High School" }, "Enter a subject."],
    ["whitespace education level", { subject: "Science", academicLevel: "\t " }, "Select an education level."],
    ["invalid subject type", { subject: 5, academicLevel: "High School" }, "Enter a subject."],
    ["invalid education level type", { subject: "Science", academicLevel: [] }, "Select an education level."],
    ["oversized subject", { subject: "a".repeat(121), academicLevel: "High School" }, "Subject must be 120 characters or fewer."],
    ["oversized education level", { subject: "Science", academicLevel: "a".repeat(101) }, "Education level must be 100 characters or fewer."],
  ])("rejects %s before generating or saving", async (_label, metadata, message) => {
    const response = await generate(post({ topic: "Solar System", questionTypes: ["mcq"], ...metadata }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(stubs.generateContent).not.toHaveBeenCalled();
    expect(stubs.assessments.size).toBe(0);
  });

  it("applies the same validation to teacher blueprints", async () => {
    stubs.user.role = "teacher";
    const response = await generate(post({ mode: "educator", topic: "Solar System", subject: "Science", questionTypes: ["mcq"] }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("Select an education level.");
    expect(stubs.generateContent).not.toHaveBeenCalled();
    expect(stubs.assessments.size).toBe(0);
  });

  it.each(["student", "educator"])("persists explicit custom metadata in %s mode", async (mode) => {
    stubs.user.role = mode === "educator" ? "teacher" : "student";
    mockAssessment();
    const response = await generate(post({
      ...baseRequest, mode, subject: "  Planetary Science  ", academicLevel: " Grade 5 ",
    }));
    expect(response.status).toBe(200);
    const { assessment } = await response.json();
    const metadata = { subject: "Planetary Science", academicLevel: "Grade 5" };
    expect(assessment).toMatchObject(metadata);
    expect(JSON.parse(stubs.assessments.get(assessment.id)!)).toMatchObject(metadata);
    const prompt = stubs.generateContent.mock.calls[0]?.[0].contents[0].parts.at(-1).text;
    expect(prompt).toContain("Subject: Planetary Science");
    expect(prompt).toContain("Academic Level: Grade 5");

    if (mode === "educator") {
      const updated = await updateWorkspace(new Request("http://localhost:3000/api/workspace", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ educatorAssessment: { ...assessment, title: "Edited blueprint" } }),
      }));
      expect(updated.status).toBe(200);
      expect(JSON.parse(stubs.assessments.get(assessment.id)!)).toMatchObject({
        ...metadata, title: "Edited blueprint",
      });
    }
  });

  it.each([
    { label: "internal adaptive defaults", types: undefined, questions: [mcq, shortAnswer, application, mcq, shortAnswer] },
    { label: "explicitly inherited formats", types: ["short_answer"], questions: Array.from({ length: 5 }, () => shortAnswer) },
  ])("allows the adaptive endpoint to use $label", async ({ types, questions }) => {
    mockAssessment(questions);
    const response = await adaptive(post({
      previousAssessmentId: "existing-science-assessment",
      subject: "Science",
      academicLevel: "Grade 5",
      questionTypes: types,
      masteryProfile: registerExtractedConcepts({
        existingProfile: [],
        subject: "Science",
        extractedConcepts: [{
          id: "solar-concept", name: "Inner planets", topic: "Solar System",
          description: "The planets closest to the Sun.", importance: "core", prerequisites: [],
        }],
      }),
    }));
    expect(response.status).toBe(200);
    const { assessment } = await response.json();
    expect(assessment).toMatchObject({
      parentAssessmentId: "existing-science-assessment", subject: "Science", academicLevel: "Grade 5",
    });
    expect(assessment.questions.map((question: Question) => question.type))
      .toEqual(questions.map(question => question.type));
  });
});

describe("Required question types", () => {
  it.each([
    { label: "omitted types", types: undefined, message: "Select at least one question type." },
    { label: "an empty list", types: [], message: "Select at least one question type." },
    { label: "null types", types: null, message: "Question types must be a list of supported formats." },
    { label: "a scalar", types: "mcq", message: "Question types must be a list of supported formats." },
    { label: "unsupported types", types: ["mcq", "essay"], message: "Invalid enum value" },
  ])("rejects $label before generation or persistence", async ({ types, message }) => {
    const response = await generate(post({ ...baseRequest, questionTypes: types }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(stubs.generateContent).not.toHaveBeenCalled();
    expect(stubs.assessments.size).toBe(0);
  });

  it("rejects a blueprint with more formats than available questions", async () => {
    stubs.user.role = "teacher";
    const response = await generate(post({
      ...baseRequest, mode: "educator", questionCount: 2, questionTypes: ["mcq", "short_answer", "application"],
    }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("Choose at least one question per selected type.");
    expect(stubs.generateContent).not.toHaveBeenCalled();
    expect(stubs.assessments.size).toBe(0);
  });

  it("accepts duplicates as one format and persists only that format", async () => {
    mockAssessment();
    const response = await generate(post({ ...baseRequest, questionTypes: ["mcq", "mcq", "mcq"] }));
    expect(response.status).toBe(200);
    const { assessment } = await response.json();
    expect(assessment.questions.map((question: Question) => question.type)).toEqual(["mcq", "mcq"]);
    const prompt = stubs.generateContent.mock.calls[0]?.[0].contents[0].parts.at(-1).text;
    expect(prompt).toMatch(/Allowed Question Types: mcq\n/);
  });

  it("keeps a short-answer-only request free of MCQs and preserves its marks", async () => {
    mockAssessment([shortAnswer, shortAnswer]);
    const response = await generate(post({ ...baseRequest, questionTypes: ["short_answer"] }));
    expect(response.status).toBe(200);
    const { assessment } = await response.json();
    expect(assessment.questions.map((question: Question) => question.type))
      .toEqual(["short_answer", "short_answer"]);
    expect(assessment.totalMarks).toBe(6);
    expect(stubs.randomInt).not.toHaveBeenCalled();
  });

  it.each([
    { label: "an unrequested format", questions: [mcq, application] },
    { label: "an omitted selected format", questions: [mcq, mcq] },
    { label: "the wrong number of questions", questions: [mcq, shortAnswer, mcq] },
  ])("retries $label and saves only the valid response", async ({ questions }) => {
    vi.useFakeTimers();
    mockAssessment(questions);
    mockAssessment([mcq, shortAnswer]);
    const result = generate(post({ ...baseRequest, questionTypes: ["mcq", "short_answer"] }));
    await vi.runAllTimersAsync();
    const response = await result;
    expect(response.status).toBe(200);
    const { assessment } = await response.json();
    expect(assessment.questions.map((question: Question) => question.type)).toEqual(["mcq", "short_answer"]);
    expect(assessment.totalMarks).toBe(4);
    expect(stubs.generateContent).toHaveBeenCalledTimes(2);
    expect(stubs.assessments.size).toBe(1);
  });

  it("returns a controlled error when every bounded attempt emits an unsupported type", async () => {
    vi.useFakeTimers();
    const invalid = { ...mcq, type: "essay" } as unknown as Question;
    stubs.generateContent.mockResolvedValue(assessmentResponse([invalid, mcq]));
    const result = generate(post(baseRequest));
    await vi.runAllTimersAsync();
    const response = await result;
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain("invalid response");
    expect(stubs.generateContent.mock.calls.length).toBeGreaterThan(1);
    expect(stubs.generateContent.mock.calls.length).toBeLessThanOrEqual(GEMINI_CONFIG.retry.maxRequests);
    expect(stubs.assessments.size).toBe(0);
  });

  it("keeps the saved type when regenerating an item", async () => {
    vi.useFakeTimers();
    stubs.generateContent.mockResolvedValueOnce({ text: JSON.stringify(mcq) })
      .mockResolvedValueOnce({ text: JSON.stringify(shortAnswer) });
    const result = regenerateSingleQuestionWithGemini({
      subject: "Science", academicLevel: "Grade 5", materialSummary: "Inner planets.", currentQuestion: shortAnswer,
    });
    await vi.runAllTimersAsync();
    const { question } = await result;
    expect(question).toMatchObject({ type: "short_answer", id: shortAnswer.id });
    expect(stubs.generateContent).toHaveBeenCalledTimes(2);
  });
});

describe("Existing papers and manual edits", () => {
  it.each(["B", "B) Venus", "Venus"])("grades legacy key %s in its original order", (key) => {
    const original = { ...mcq, correctAnswer: key };
    expect(grade(original, "Venus").marksAwarded).toBe(1);
    expect(grade(original, "Mercury").marksAwarded).toBe(0);
    expect(grade(original, "B").marksAwarded).toBe(1);
    expect(getMcqAnswerDisplay(original.options, key)).toEqual({ index: 1, label: "B. Venus" });
    expect(original.options).toEqual(mcq.options);
  });

  it("keeps the original legacy answer when an educator reorders options", () => {
    const original = { ...mcq, correctAnswer: "A" };
    const draft = { ...original, options: ["Venus", "Mercury", "Mars", "Earth"] };
    const result = validateEditedMcq(original, draft);
    expect(result).toMatchObject({ question: { options: draft.options, correctAnswer: "Mercury" } });
    const explicit = validateEditedMcq(original, { ...draft, correctAnswer: "Earth" });
    expect(explicit).toMatchObject({ question: { correctAnswer: "Earth" } });
    expect(stubs.randomInt).not.toHaveBeenCalled();
  });

  it("flags a stale key or a position-dependent reorder in the editor", () => {
    expect(validateEditedMcq(mcq, { ...mcq, options: ["Venus", "Earth", "Mars"] })).toHaveProperty("error");
    const original = { ...mcq, explanation: "Option A is correct." };
    const reordered = { ...original, options: ["Venus", "Mercury", "Earth", "Mars"] };
    expect(validateEditedMcq(original, reordered)).toHaveProperty("error");
  });
});

describe("MCQ answer presentation", () => {
  it("labels every saved option, with text and color for the selected and correct choices", () => {
    const question = { ...mcq, options: ["A. Mars", "B. Venus", "C. Mercury", "D. Earth"], correctAnswer: "C" };
    const html = renderToStaticMarkup(createElement(McqResultAnswers, { question, evaluation: grade(question, "Venus") }));
    const rows = html.match(/<li\b.*?<\/li>/g) ?? [];
    expect(rows).toHaveLength(4);
    expect(rows.map(row => /<span[^>]*>([^<]+)/.exec(row)?.[1]))
      .toEqual(["A. Mars", "B. Venus", "C. Mercury", "D. Earth"]);
    expect(rows[1]).toContain("Selected · Incorrect");
    expect(rows[1]).toContain("bg-rose-50");
    expect(rows[2]).toContain(">Correct<");
    expect(rows[2]).toContain("bg-emerald-50");
  });

  it("lists the correct option and leaves all choices unselected for a blank response", () => {
    const html = renderToStaticMarkup(createElement(McqResultAnswers, { question: mcq, evaluation: grade(mcq, "  ") }));
    expect(html).toContain("No answer submitted");
    expect(html).toContain("A. Mercury");
    expect(html).not.toMatch(/Selected|bg-rose-50/);
  });

  it("omits unverified letters for stale, ambiguous, and out-of-range keys", () => {
    expect(getMcqAnswerDisplay(mcq.options, "B. Mercury")).toEqual({ index: -1, label: "Mercury (option unavailable)" });
    expect(getMcqAnswerDisplay(["Mars", "mars"], "Mars")).toEqual({ index: -1, label: "Mars (option unavailable)" });
    expect(getMcqAnswerDisplay(mcq.options, "E")).toEqual({ index: -1, label: "Option unavailable" });
    expect(getMcqAnswerDisplay(undefined, "Mercury")).toEqual({ index: -1, label: "Mercury (option unavailable)" });
    expect(getMcqAnswerDisplay(["Mars", "C", "Earth"], "C")).toEqual({ index: 1, label: "B. C" });
  });

  it("prints the current key after edits and excludes all grading metadata from question-only exports", async () => {
    mockAssessment([{ ...mcq, correctAnswer: "A" }, shortAnswer]);
    const { assessment } = await generateAssessmentWithGemini(GenerationRequestSchema.parse({
      ...baseRequest, mode: "educator", questionTypes: ["mcq", "short_answer"],
    }));
    const [generated, written] = assessment.questions;
    const renderPaper = (paper: Assessment, printMode: "paper" | "answer_key") =>
      renderToStaticMarkup(createElement(PaperPrintView, { paper, printMode }));
    expect(renderPaper(assessment, "answer_key")).toContain("Correct Choice:</strong> D. Mercury");

    const original = { ...generated!, correctAnswer: "D" };
    const edited = validateEditedMcq(original, { ...original, options: ["Earth", "Mercury", "Mars", "Venus"] });
    if ("error" in edited) throw new Error(edited.error);
    const updated = validateEditedMcq(edited.question, { ...edited.question, correctAnswer: "Mars" });
    if ("error" in updated) throw new Error(updated.error);
    const reordered = { ...assessment, questions: [edited.question, written!] };
    expect(renderPaper(reordered, "answer_key")).toContain("Correct Choice:</strong> B. Mercury");

    const saved = AssessmentSchema.parse(JSON.parse(JSON.stringify({ ...assessment, questions: [updated.question, written] })));
    const key = renderPaper(saved, "answer_key");
    expect(key).toContain("Correct Choice:</strong> C. Mars");
    expect(key).toContain("Earth&#x27;s axial tilt changes");
    const paper = renderPaper(saved, "paper");
    expect(paper).toContain("C. Mars");
    expect(paper).toContain("A. Earth");
    for (const field of ["Correct Choice", "Expected Answer", "Explanation", "Rubric", mcq.expectedAnswer, shortAnswer.explanation]) {
      expect(paper).not.toContain(field);
    }
  });
});

describe("Assessment evaluation route deadline", () => {
  async function evaluationFixture() {
    mockAssessment([shortAnswer, mcq]);
    const { assessment } = await generateAssessmentWithGemini(GenerationRequestSchema.parse({
      ...baseRequest, questionTypes: ["short_answer", "mcq"],
    }));
    stubs.assessments.set(assessment.id, JSON.stringify({ ...assessment, ownerUserId: stubs.user.uid }));
    stubs.generateContent.mockClear();
    const questionId = assessment.questions[0]!.id;
    return {
      body: {
        assessmentId: assessment.id,
        answers: [{ questionId, responseText: "Earth is tilted." }],
      },
      grading: { text: JSON.stringify({ evaluations: [{
        questionId, marksAwarded: 2, correctness: "partial",
        explanation: "Identifies axial tilt.",
        recommendedRevision: "Connect tilt to the angle of sunlight.",
        constructiveFeedback: "Explain how the tilt affects sunlight.",
      }] }) },
    };
  }

  it("skips synthesis when the route has fewer than ten seconds left and saves the complete grade", async () => {
    const { body, grading } = await evaluationFixture();
    vi.useFakeTimers();
    stubs.workspaceDelayMs = 80_000;
    stubs.generateContent.mockImplementationOnce(() => new Promise(resolve => {
      setTimeout(() => resolve(grading), 39_000);
    }));
    const result = evaluate(post(body));
    await vi.advanceTimersByTimeAsync(119_000);
    const response = await result;
    expect(response.status).toBe(200);
    expect((await response.json()).result.totalMarksAwarded).toBe(2);
    expect(stubs.generateContent).toHaveBeenCalledTimes(1);
    expect(stubs.saveEvaluationResult).toHaveBeenCalledOnce();
    expect(stubs.releaseEvaluationLock).toHaveBeenCalledOnce();
  });

  it("aborts synthesis at the shared 125-second cutoff and leaves evaluation retryable", async () => {
    const { body, grading } = await evaluationFixture();
    vi.useFakeTimers();
    stubs.workspaceDelayMs = 80_000;
    let synthesisSignal: AbortSignal | undefined;
    stubs.generateContent.mockImplementationOnce(() => new Promise(resolve => {
      setTimeout(() => resolve(grading), 30_000);
    })).mockImplementationOnce(({ config }) => new Promise((_, reject) => {
      synthesisSignal = config.abortSignal;
      synthesisSignal!.addEventListener("abort", () => reject(synthesisSignal!.reason), { once: true });
    }));
    const result = evaluate(post(body));
    await vi.advanceTimersByTimeAsync(124_999);
    expect(stubs.generateContent).toHaveBeenCalledTimes(2);
    expect(synthesisSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const response = await result;
    expect(response.status).toBe(504);
    expect(synthesisSignal?.aborted).toBe(true);
    expect(stubs.saveEvaluationResult).not.toHaveBeenCalled();
    expect(stubs.updateAssessmentLifecycle.mock.calls.map(call => call[2])).toEqual(["evaluating", "evaluation_failed"]);
    expect(stubs.releaseEvaluationLock).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels in-flight grading on caller disconnect without saving a result", async () => {
    const { body } = await evaluationFixture();
    vi.useFakeTimers();
    const caller = new AbortController();
    const abort = vi.fn();
    stubs.generateContent.mockImplementationOnce(({ config }) => new Promise((_, reject) => {
      const signal: AbortSignal = config.abortSignal;
      signal.addEventListener("abort", () => {
        abort();
        reject(signal.reason);
      }, { once: true });
    }));
    const result = evaluate(post(body, caller.signal));
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();
    expect((await result).status).toBe(499);
    expect(abort).toHaveBeenCalledOnce();
    expect(stubs.generateContent).toHaveBeenCalledTimes(1);
    expect(stubs.saveEvaluationResult).not.toHaveBeenCalled();
    expect(stubs.updateAssessmentLifecycle.mock.calls.map(call => call[2])).toEqual(["evaluating", "evaluation_failed"]);
    expect(stubs.releaseEvaluationLock).toHaveBeenCalledOnce();
  });
});
