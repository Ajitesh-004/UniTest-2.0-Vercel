import "server-only";
import { Type, type Schema } from "@google/genai";
import { z } from "zod";
import { generateStructuredWithRetry } from "@/lib/gemini/client";
import {
  QualityAuditReportSchema,
  type Assessment,
  type QualityAuditReport,
} from "@/lib/schemas";

/**
 * Educator AI Question Quality Auditor.
 * Audits generated or edited question papers for ambiguity, factual accuracy,
 * duplication, difficulty alignment, syllabus relevance, and rubric completeness.
 */

const AuditRawSchema = z.object({
  overallQualityScore: z.number().min(0).max(100),
  readyForApproval: z.boolean(),
  summary: z.string().min(5),
  checks: z.object({
    ambiguityPassed: z.boolean(),
    factualAccuracyPassed: z.boolean(),
    zeroDuplication: z.boolean(),
    difficultyAligned: z.boolean(),
    syllabusRelevant: z.boolean(),
  }),
  issues: z.array(
    z.object({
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
      finding: z.string().min(3),
      suggestedFix: z.string().optional().nullable(),
    })
  ),
});

const AUDIT_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    overallQualityScore: { type: Type.NUMBER },
    readyForApproval: { type: Type.BOOLEAN },
    summary: { type: Type.STRING },
    checks: {
      type: Type.OBJECT,
      properties: {
        ambiguityPassed: { type: Type.BOOLEAN },
        factualAccuracyPassed: { type: Type.BOOLEAN },
        zeroDuplication: { type: Type.BOOLEAN },
        difficultyAligned: { type: Type.BOOLEAN },
        syllabusRelevant: { type: Type.BOOLEAN },
      },
      required: [
        "ambiguityPassed",
        "factualAccuracyPassed",
        "zeroDuplication",
        "difficultyAligned",
        "syllabusRelevant",
      ],
    },
    issues: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          questionId: { type: Type.STRING },
          questionNumber: { type: Type.INTEGER },
          severity: {
            type: Type.STRING,
            enum: ["pass", "suggestion", "warning", "critical"],
          },
          category: {
            type: Type.STRING,
            enum: [
              "ambiguity",
              "factual_accuracy",
              "duplication",
              "difficulty_alignment",
              "syllabus_relevance",
              "rubric_clarity",
            ],
          },
          finding: { type: Type.STRING },
          suggestedFix: { type: Type.STRING, nullable: true },
        },
        required: ["questionId", "questionNumber", "severity", "category", "finding"],
      },
    },
  },
  required: ["overallQualityScore", "readyForApproval", "summary", "checks", "issues"],
};

export async function auditAssessmentQualityWithGemini(
  assessment: Assessment,
  signal?: AbortSignal,
  deadlineAt?: number
): Promise<{ report: QualityAuditReport; modelUsed: string }> {
  const serializedQuestions = assessment.questions.map((q, idx) => ({
    questionNumber: idx + 1,
    questionId: q.id,
    type: q.type,
    bloomLevel: q.bloomLevel,
    difficulty: q.difficulty,
    concept: q.concept,
    maxMarks: q.maxMarks,
    questionText: q.questionText,
    options: q.options,
    correctAnswer: q.correctAnswer,
    expectedAnswer: q.expectedAnswer,
    rubric: q.rubric,
  }));

  const prompt = `Audit the following ${assessment.questions.length}-question examination paper for psychometric and academic quality.

Paper Title: ${assessment.title}
Subject: ${assessment.subject} (${assessment.academicLevel})
Syllabus / Material Summary: ${assessment.materialSummary}

Questions JSON:
${JSON.stringify(serializedQuestions, null, 2)}

Check every question for:
1. Ambiguity or confusing phrasing (including MCQ distractor overlap).
2. Factual and academic correctness of the answer key and explanation.
3. Question duplication or excessive overlap across items.
4. Alignment between stated difficulty / Bloom's Taxonomy level and actual cognitive demand.
5. Relevance to the stated subject and material summary.
6. Clarity and point consistency of the grading rubric.`;

  const { data, modelUsed } = await generateStructuredWithRetry({
    signal,
    deadlineAt,
    operation: "assessment.quality_audit",
    tier: "reasoning",
    systemInstruction:
      "You are UniTest's Senior Psychometric & Examination Quality Auditor. Provide rigorous, constructive, truthful quality verification for educators.",
    parts: [{ text: prompt }],
    responseSchema: AUDIT_RESPONSE_SCHEMA,
    zodSchema: AuditRawSchema,
    temperature: 0.15,
  });

  const report = QualityAuditReportSchema.parse({
    auditedAt: new Date().toISOString(),
    ...data,
  });

  return { report, modelUsed };
}
