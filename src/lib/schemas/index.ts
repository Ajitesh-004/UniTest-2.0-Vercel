import { z } from "zod";

/**
 * Shared TypeScript & Zod runtime validation schemas for UniTest 2.0.
 * Enforces strict contracts across API routes, Gemini structured outputs,
 * assessment lifecycle transitions, authentication/RBAC, classrooms, mastery engine, and UI.
 */

export const BloomLevelSchema = z.enum([
  "remember",
  "understand",
  "apply",
  "analyze",
  "evaluate",
  "create",
]);
export type BloomLevel = z.infer<typeof BloomLevelSchema>;

export const DifficultyLevelSchema = z.enum(["easy", "medium", "hard"]);
export type DifficultyLevel = z.infer<typeof DifficultyLevelSchema>;

const questionTypes = [
  "mcq",
  "true_false",
  "short_answer",
  "long_answer",
  "application",
] as const;

export const QuestionTypeSchema = z.enum(questionTypes, {
  error: issue => typeof issue.input === "string"
    ? `Invalid enum value. Expected ${questionTypes.map(type => `'${type}'`).join(" | ")}`
    : undefined,
});
export type QuestionType = z.infer<typeof QuestionTypeSchema>;

export const MasteryStatusSchema = z.enum([
  "unassessed",
  "critical",
  "developing",
  "proficient",
  "mastered",
]);
export type MasteryStatus = z.infer<typeof MasteryStatusSchema>;

export const RecommendedActionSchema = z.enum(["revise", "practice", "advance"]);
export type RecommendedAction = z.infer<typeof RecommendedActionSchema>;

export const WorkspaceRoleSchema = z.enum(["student", "educator"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRoleSchema>;

/** Canonical authenticated account roles */
export const AccountRoleSchema = z.enum(["student", "teacher"]);
export type AccountRole = z.infer<typeof AccountRoleSchema>;

/** Explicit Assessment Lifecycle State Machine (Issue 5) */
export const AssessmentLifecycleStatusSchema = z.enum([
  "draft",
  "ready",
  "in_progress",
  "submitted",
  "evaluating",
  "completed",
  "evaluation_failed",
  "abandoned",
]);
export type AssessmentLifecycleStatus = z.infer<
  typeof AssessmentLifecycleStatusSchema
>;

export const UploadedMediaSchema = z.object({
  fileName: z.string().min(1).max(260),
  mimeType: z.string().min(3).max(120),
  base64Data: z.string().min(8),
});
export type UploadedMedia = z.infer<typeof UploadedMediaSchema>;

export const ExtractedConceptSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  topic: z.string().min(1),
  description: z.string().min(1),
  importance: z.enum(["core", "supporting", "advanced"]),
  prerequisites: z.array(z.string()).default([]),
  sourceReference: z.string().optional().nullable(),
});
export type ExtractedConcept = z.infer<typeof ExtractedConceptSchema>;

export const MaterialAnalysisSchema = z.object({
  title: z.string().min(1),
  subject: z.string().min(1),
  academicLevel: z.string().min(1),
  summary: z.string().min(1),
  keyTakeaways: z.array(z.string()).min(1),
  concepts: z.array(ExtractedConceptSchema).min(1),
});
export type MaterialAnalysis = z.infer<typeof MaterialAnalysisSchema>;

export const RubricCriterionSchema = z.object({
  criterion: z.string().min(1),
  maxPoints: z.number().positive(),
  description: z.string().min(1),
});
export type RubricCriterion = z.infer<typeof RubricCriterionSchema>;

export const QuestionSchema = z.object({
  id: z.string().min(1),
  type: QuestionTypeSchema,
  questionText: z.string().min(3),
  options: z.array(z.string()).optional().default([]),
  correctAnswer: z.string().min(1),
  expectedAnswer: z.string().min(1),
  explanation: z.string().min(1),
  difficulty: DifficultyLevelSchema,
  bloomLevel: BloomLevelSchema,
  topic: z.string().min(1),
  concept: z.string().min(1),
  maxMarks: z.number().min(1).max(50),
  rubric: z.array(RubricCriterionSchema).default([]),
  sourceReference: z.string().optional().nullable(),
  educatorApproved: z.boolean().optional().default(false),
});
export type Question = z.infer<typeof QuestionSchema>;

/**
 * Sanitized question sent to the browser during active Student Assessment Mode.
 * Strictly omits correctAnswer, expectedAnswer, explanation, and grading rubric.
 */
export const ClientSafeQuestionSchema = QuestionSchema.omit({
  correctAnswer: true,
  expectedAnswer: true,
  explanation: true,
  rubric: true,
});
export type ClientSafeQuestion = z.infer<typeof ClientSafeQuestionSchema>;

export const QuestionAuditIssueSchema = z.object({
  questionId: z.string(),
  questionNumber: z.number().int().positive(),
  severity: z.enum(["pass", "suggestion", "warning", "critical"]),
  category: z.enum([
    "ambiguity",
    "factual_accuracy",
    "duplication",
    "difficulty_alignment",
    "syllabus_relevance",
    "rubric_clarity",
  ]),
  finding: z.string().min(1),
  suggestedFix: z.string().optional().nullable(),
});
export type QuestionAuditIssue = z.infer<typeof QuestionAuditIssueSchema>;

export const QualityAuditReportSchema = z.object({
  auditedAt: z.string(),
  overallQualityScore: z.number().min(0).max(100),
  readyForApproval: z.boolean(),
  summary: z.string().min(1),
  checks: z.object({
    ambiguityPassed: z.boolean(),
    factualAccuracyPassed: z.boolean(),
    zeroDuplication: z.boolean(),
    difficultyAligned: z.boolean(),
    syllabusRelevant: z.boolean(),
  }),
  issues: z.array(QuestionAuditIssueSchema),
});
export type QualityAuditReport = z.infer<typeof QualityAuditReportSchema>;

export const ClassroomAssessmentContextSchema = z.object({
  classroomId: z.string().min(1),
  teacherId: z.string().min(1),
  enrollmentId: z.string().min(1),
  consentId: z.string().min(1),
});
export type ClassroomAssessmentContext = z.infer<typeof ClassroomAssessmentContextSchema>;

export const AssessmentSchema = z.object({
  id: z.string().min(1),
  ownerUserId: z.string().optional().nullable(),
  classroomId: z.string().optional().nullable(),
  classroomContext: ClassroomAssessmentContextSchema.optional(),
  sharedWithClassroom: z.boolean().optional().default(false),
  title: z.string().min(1),
  subject: z.string().min(1),
  academicLevel: z.string().min(1),
  mode: z.enum(["student", "educator", "adaptive"]),
  lifecycleStatus: AssessmentLifecycleStatusSchema.default("ready"),
  attemptNumber: z.number().int().min(1).default(1),
  sourceTemplateId: z.string().optional().nullable(),
  completedResultId: z.string().optional().nullable(),
  lastEvaluationError: z.string().optional().nullable(),
  isPreview: z.boolean().optional().default(false),
  parentAssessmentId: z.string().optional().nullable(),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
  durationMinutes: z.number().int().min(1).max(240),
  totalMarks: z.number().positive(),
  materialSummary: z.string().default(""),
  sourceTextExcerpt: z.string().optional(),
  extractedConcepts: z.array(ExtractedConceptSchema).default([]),
  questions: z.array(QuestionSchema).min(1),
  adaptiveRationale: z.string().optional().nullable(),
  targetConcepts: z.array(z.string()).optional().default([]),
  qualityAudit: QualityAuditReportSchema.optional().nullable(),
  educatorApproved: z.boolean().optional().default(false),
});
export type Assessment = z.infer<typeof AssessmentSchema>;

export const ClientAssessmentPayloadSchema = AssessmentSchema.omit({
  questions: true,
}).extend({
  questions: z.array(ClientSafeQuestionSchema),
  sealedGradingVault: z.string().min(10),
});
export type ClientAssessmentPayload = z.infer<typeof ClientAssessmentPayloadSchema>;

export const BloomDistributionSchema = z.object({
  remember: z.number().min(0).max(100).default(15),
  understand: z.number().min(0).max(100).default(25),
  apply: z.number().min(0).max(100).default(25),
  analyze: z.number().min(0).max(100).default(20),
  evaluate: z.number().min(0).max(100).default(10),
  create: z.number().min(0).max(100).default(5),
});
export type BloomDistribution = z.infer<typeof BloomDistributionSchema>;

export const DifficultyDistributionSchema = z.object({
  easy: z.number().min(0).max(100).default(30),
  medium: z.number().min(0).max(100).default(50),
  hard: z.number().min(0).max(100).default(20),
});
export type DifficultyDistribution = z.infer<typeof DifficultyDistributionSchema>;

export const AdaptiveTargetConceptSchema = z.object({
  concept: z.string(),
  topic: z.string(),
  currentScore: z.number().nullable(),
  status: MasteryStatusSchema,
  priorMisconceptions: z.array(z.string()).default([]),
  targetDifficulty: DifficultyLevelSchema,
  targetBloom: BloomLevelSchema,
});
export type AdaptiveTargetConcept = z.infer<typeof AdaptiveTargetConceptSchema>;

export const AssessmentGenerationMetadataSchema = z.object({
  subject: z.string({
    error: "Enter a subject.",
  }).trim().min(1, "Enter a subject.").max(120, "Subject must be 120 characters or fewer."),
  academicLevel: z.string({
    error: "Select an education level.",
  }).trim().min(1, "Select an education level.").max(100, "Education level must be 100 characters or fewer."),
});

export const QUESTION_TYPES_REQUIRED = "Select at least one question type.";
export const QUESTION_COUNT_FOR_TYPES = "Choose at least one question per selected type.";

export const AssessmentQuestionTypesSchema = z.array(QuestionTypeSchema, {
  error: issue => issue.input === undefined
    ? QUESTION_TYPES_REQUIRED
    : "Question types must be a list of supported formats.",
}).min(1, QUESTION_TYPES_REQUIRED).transform(types => [...new Set(types)]);

export const GenerationRequestSchema = AssessmentGenerationMetadataSchema.extend({
  mode: z.enum(["student", "educator", "adaptive"]).default("student"),
  examTitle: z.string().max(180).optional(),
  topic: z.string().max(500).optional(),
  sourceText: z.string().max(45000).optional(),
  uploadedFile: UploadedMediaSchema.optional(),
  questionCount: z.number().int().min(2).max(25).default(6),
  durationMinutes: z.number().int().min(3).max(240).default(20),
  questionTypes: AssessmentQuestionTypesSchema,
  difficultyFocus: z.enum(["balanced", "easy", "medium", "hard", "custom"]).default("balanced"),
  difficultyDistribution: DifficultyDistributionSchema.optional(),
  bloomLevels: z
    .array(BloomLevelSchema)
    .min(1)
    .default(["understand", "apply", "analyze"]),
  bloomDistribution: BloomDistributionSchema.optional(),
  parentAssessmentId: z.string().optional(),
  adaptiveTargets: z.array(AdaptiveTargetConceptSchema).optional(),
  avoidQuestionTexts: z.array(z.string()).optional(),
  classroomId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional(),
  sharedWithClassroom: z.boolean().optional().default(false),
}).refine(({ questionCount, questionTypes }) => questionCount >= questionTypes.length, {
  path: ["questionCount"],
  message: QUESTION_COUNT_FOR_TYPES,
});
export type GenerationRequest = z.infer<typeof GenerationRequestSchema>;

export const StudentAnswerInputSchema = z.object({
  questionId: z.string().min(1),
  responseText: z.string().max(12000).default(""),
  handwrittenImage: UploadedMediaSchema.optional(),
  timeSpentSeconds: z.number().min(0).optional(),
});
export type StudentAnswerInput = z.infer<typeof StudentAnswerInputSchema>;

export const EvaluationRequestSchema = z.object({
  assessmentId: z.string().min(1),
  sealedGradingVault: z.string().optional(),
  durationTakenSeconds: z.number().min(0).default(0),
  answers: z.array(StudentAnswerInputSchema).max(25),
  isPreview: z.boolean().optional().default(false),
  sharedWithClassroom: z.boolean().optional().default(false),
});
export type EvaluationRequest = z.infer<typeof EvaluationRequestSchema>;

export const QuestionEvaluationSchema = z.object({
  questionId: z.string().min(1),
  marksAwarded: z.number().min(0),
  maxMarks: z.number().positive(),
  correctness: z.enum(["correct", "partial", "incorrect", "unanswered"]),
  explanation: z.string().min(1),
  identifiedMisconception: z.string().nullable().optional(),
  relevantConcept: z.string().min(1),
  topic: z.string().min(1),
  bloomLevel: BloomLevelSchema,
  difficulty: DifficultyLevelSchema,
  recommendedRevision: z.string().min(1),
  constructiveFeedback: z.string().min(1),
  studentResponse: z.string().default(""),
  handwrittenTranscription: z.string().nullable().optional(),
});
export type QuestionEvaluation = z.infer<typeof QuestionEvaluationSchema>;

export const RevisionActivitySchema = z.object({
  id: z.string().min(1),
  concept: z.string().min(1),
  topic: z.string().min(1),
  priority: z.enum(["high", "medium", "low"]),
  activityTitle: z.string().min(1),
  studyGuidance: z.string().min(1),
  whyRecommended: z.string().min(1),
  targetBloomNext: BloomLevelSchema,
  estimatedMinutes: z.number().int().min(3).max(120),
});
export type RevisionActivity = z.infer<typeof RevisionActivitySchema>;

export const ConceptMasteryHistoryPointSchema = z.object({
  timestamp: z.string(),
  score: z.number().min(0).max(100),
  assessmentId: z.string(),
  assessmentTitle: z.string(),
});
export type ConceptMasteryHistoryPoint = z.infer<typeof ConceptMasteryHistoryPointSchema>;

export const ConceptMasteryRecordSchema = z.object({
  concept: z.string().min(1),
  topic: z.string().min(1),
  subject: z.string().min(1),
  status: MasteryStatusSchema,
  masteryScore: z.number().min(0).max(100).nullable(),
  previousScore: z.number().min(0).max(100).nullable(),
  delta: z.number().nullable(),
  questionsAttempted: z.number().int().min(0),
  highestBloomDemonstrated: BloomLevelSchema.nullable().optional(),
  misconceptions: z.array(z.string()).default([]),
  recommendedAction: RecommendedActionSchema,
  explanation: z.string(),
  lastAssessedAt: z.string().nullable().optional(),
  history: z.array(ConceptMasteryHistoryPointSchema).default([]),
});
export type ConceptMasteryRecord = z.infer<typeof ConceptMasteryRecordSchema>;

export const AssessmentResultSchema = z.object({
  id: z.string().min(1),
  ownerUserId: z.string().optional().nullable(),
  classroomContext: ClassroomAssessmentContextSchema.optional(),
  sharedWithClassroom: z.boolean().optional().default(false),
  isPreview: z.boolean().optional().default(false),
  attemptNumber: z.number().int().min(1).default(1),
  assessmentId: z.string().min(1),
  parentAssessmentId: z.string().nullable().optional(),
  assessmentTitle: z.string().min(1),
  subject: z.string().min(1),
  academicLevel: z.string().default("Undergraduate"),
  mode: z.enum(["student", "educator", "adaptive"]).default("student"),
  submittedAt: z.string(),
  durationTakenSeconds: z.number().min(0),
  totalMarksAwarded: z.number().min(0),
  totalMaxMarks: z.number().positive(),
  percentage: z.number().min(0).max(100),
  evaluations: z.array(QuestionEvaluationSchema),
  unlockedQuestions: z.array(QuestionSchema),
  strengths: z.array(z.string()),
  weaknesses: z.array(z.string()),
  misconceptionsSummary: z.array(z.string()),
  overallDecision: RecommendedActionSchema,
  overallDecisionRationale: z.string(),
  revisionPlan: z.array(RevisionActivitySchema),
  conceptDeltas: z.array(
    z.object({
      concept: z.string(),
      topic: z.string(),
      before: z.number().nullable(),
      after: z.number(),
      status: MasteryStatusSchema,
    })
  ),
  bloomBreakdown: z.array(
    z.object({
      bloomLevel: BloomLevelSchema,
      awarded: z.number(),
      max: z.number(),
      percentage: z.number(),
      count: z.number().int(),
    })
  ),
  difficultyBreakdown: z.array(
    z.object({
      difficulty: DifficultyLevelSchema,
      awarded: z.number(),
      max: z.number(),
      percentage: z.number(),
      count: z.number().int(),
    })
  ),
  updatedMasteryProfile: z.array(ConceptMasteryRecordSchema),
});
export type AssessmentResult = z.infer<typeof AssessmentResultSchema>;

export const TutorChatMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(20000),
  createdAt: z.string(),
  groundingType: z.enum(["material_grounded", "general_knowledge", "hybrid"]).optional(),
  failed: z.boolean().optional(),
});
export type TutorChatMessage = z.infer<typeof TutorChatMessageSchema>;

export const TutorRequestSchema = z.object({
  message: z.string().min(1).max(4000),
  intent: z
    .enum(["explain", "hint", "mistake_review", "analogy", "revision", "general"])
    .default("general"),
  history: z.array(TutorChatMessageSchema).max(20).default([]),
  context: z
    .object({
      subject: z.string().optional(),
      academicLevel: z.string().optional(),
      materialSummary: z.string().optional(),
      sourceTextExcerpt: z.string().optional(),
      weakConcepts: z.array(z.string()).optional(),
      misconceptions: z.array(z.string()).optional(),
      recentMistakes: z
        .array(
          z.object({
            questionText: z.string(),
            studentAnswer: z.string(),
            correctAnswer: z.string(),
            concept: z.string(),
          })
        )
        .optional(),
      masterySummary: z
        .array(
          z.object({
            concept: z.string(),
            score: z.number().nullable(),
            status: MasteryStatusSchema,
          })
        )
        .optional(),
    })
    .optional(),
});
export type TutorRequest = z.infer<typeof TutorRequestSchema>;

/** User Profile, Classroom & Enrollment Schemas (Phase C & D) */
export const UserProfileSchema = z.object({
  uid: z.string().min(1),
  email: z.string().email(),
  fullName: z.string().min(2).max(120),
  role: AccountRoleSchema,
  emailVerified: z.boolean().default(false),
  teacherVerified: z.boolean().default(false),
  teacherVerificationStatus: z
    .enum(["not_applicable", "pending", "verified"])
    .default("not_applicable"),
  institution: z.string().max(160).optional().default(""),
  academicLevel: z.string().max(100).optional().default(""),
  department: z.string().max(120).optional().default(""),
  specialization: z.string().max(140).optional().default(""),
  shareProgressWithClassrooms: z.boolean().default(true),
  launchEligibility: z.object({
    adultConfirmed: z.literal(true),
    policyVersion: z.string(),
    acceptedAt: z.iso.datetime(),
  }).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type UserProfile = z.infer<typeof UserProfileSchema>;

export const ClassroomSchema = z.object({
  id: z.string().min(1),
  teacherId: z.string().min(1),
  teacherName: z.string().min(1),
  name: z.string().min(2).max(140),
  subject: z.string().min(2).max(120),
  academicLevel: z.string().max(100).default("Undergraduate"),
  description: z.string().max(500).optional().default(""),
  enrollmentCode: z.string().min(6).max(12),
  studentCount: z.number().int().min(0).default(0),
  createdAt: z.string(),
});
export type Classroom = z.infer<typeof ClassroomSchema>;

export const ClassroomConsentSchema = z.object({
  id: z.string().min(1),
  granted: z.boolean(),
  recordedAt: z.iso.datetime(),
  policyVersion: z.number().int().positive(),
});
export type ClassroomConsent = z.infer<typeof ClassroomConsentSchema>;

export const EnrollmentSchema = z.object({
  id: z.string().min(1),
  classroomId: z.string().min(1),
  classroomName: z.string(),
  subject: z.string(),
  teacherId: z.string().min(1),
  teacherName: z.string(),
  studentId: z.string().min(1),
  studentName: z.string(),
  studentEmail: z.string().email(),
  shareAssessments: z.boolean().default(true),
  consent: ClassroomConsentSchema.optional(),
  joinedAt: z.string(),
});
export type Enrollment = z.infer<typeof EnrollmentSchema>;
