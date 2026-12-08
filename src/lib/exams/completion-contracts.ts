import { z } from "zod";
import { QuestionEvaluationSchema } from "@/lib/schemas";
import { answerSaveSchema, examId } from "./student-contracts";
import type { IntegritySummary } from "./integrity-contracts";

export const submitExamSchema = z.strictObject({
  writerKey: examId, leaseEpoch: z.number().int().positive(),
  finalAnswer: answerSaveSchema.omit({ writerKey: true, leaseEpoch: true }).optional(),
});
export type SubmitExam = z.infer<typeof submitExamSchema>;
export type ExamReceipt = {
  attemptId: string;
  assignmentId: string;
  title: string;
  submittedAt: string;
  reason: "normal" | "deadline" | "assignment_closed" | "integrity" | "interruption" | "enrollment_ended" | "administrative";
};
export type ExamResultStatus = {
  receipt: ExamReceipt;
  serverNow: string;
  grading: "queued" | "running" | "retry" | "graded" | "needs_review";
  release: "pending" | "locked" | "released";
  earliestAt: string | null;
  incident?: IntegritySummary;
};

export const restrictedGradeSchema = z.object({
  totalMarks: z.number().positive(),
  awardedMarks: z.number().nonnegative(),
  method: z.enum(["objective", "rubric"]),
  questions: z.array(z.object({
    id: z.string(), text: z.string(), type: z.string(), options: z.array(z.string()),
    correctAnswer: z.string(), evaluation: QuestionEvaluationSchema,
  })).min(1),
});
export type ExamGrade = z.infer<typeof restrictedGradeSchema>;
export type ExamResult = Omit<ExamGrade, "method"> & {
  receipt: ExamReceipt;
  releasedAt: string;
  revision: { questionId: string; recommendation: string }[];
};
