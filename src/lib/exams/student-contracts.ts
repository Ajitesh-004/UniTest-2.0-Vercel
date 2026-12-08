import { z } from "zod";
import { ClassroomIdSchema } from "@/lib/classrooms/consent";
import type { QuestionType } from "@/lib/schemas";
import type { ExamContact, ExamRetake } from "./recovery-contracts";

export const EXAM_CONSENT_VERSION = 1;
export const EXAM_RULES_VERSION = 1;
export const examId = z.uuid();
export const consentActionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("grant"), classroomId: ClassroomIdSchema,
    consentVersion: z.literal(EXAM_CONSENT_VERSION), rulesVersion: z.literal(EXAM_RULES_VERSION),
    acknowledgeSharing: z.literal(true), acknowledgeMonitoringAndDelay: z.literal(true),
    expectedConsentId: examId.nullable(),
  }),
  z.strictObject({ action: z.literal("withdraw"), classroomId: ClassroomIdSchema, expectedConsentId: examId }),
]);
export const attemptStartSchema = z.strictObject({
  classroomId: ClassroomIdSchema, consentId: examId, startKey: examId, writerKey: examId, retakeGrantId: examId.optional(),
});
export const writerClaimSchema = z.strictObject({
  writerKey: examId, expectedEpoch: z.number().int().positive(),
});
export const examAnswerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("option"), optionId: z.string().regex(/^option-[1-9][0-9]*$/) }),
  z.strictObject({ kind: z.literal("text"), text: z.string().max(12_000) }),
  z.strictObject({ kind: z.literal("blank") }),
]);
export const answerSaveSchema = z.strictObject({
  writerKey: examId, leaseEpoch: z.number().int().positive(),
  expectedRevision: z.number().int().nonnegative(), questionId: z.string().min(1).max(256),
  answer: examAnswerSchema,
});

export type ConsentAction = z.infer<typeof consentActionSchema>;
export type AttemptStart = z.infer<typeof attemptStartSchema>;
export type WriterClaim = z.infer<typeof writerClaimSchema>;
export type AnswerSave = z.infer<typeof answerSaveSchema>;
export type ExamAnswer = z.infer<typeof examAnswerSchema>;

export type StudentAssignment = {
  id: string;
  title: string;
  teacherName: string;
  instructions: string;
  availableAt: string;
  closesAt: string;
  durationMinutes: number;
  questionCount: number;
  maxMarks: number;
  remainingAttempts: number;
  status: "upcoming" | "available" | "in_progress" | "closed";
  classrooms: { id: string; name: string; sharingEnabled: boolean }[];
  boundClassroomId: string | null;
  consent: { id: string; current: boolean } | null;
  activeAttemptId: string | null;
  retake?: ExamRetake;
};

export type StudentExamQuestion = {
  id: string;
  type: QuestionType;
  text: string;
  maxMarks: number;
  options: { id: string; text: string }[];
};
export type StudentExamAttempt = {
  id: string;
  assignmentId: string;
  title: string;
  instructions: string;
  state: "in_progress" | "interrupted" | "expired" | "finalized";
  startedAt: string;
  deadlineAt: string;
  serverNow: string;
  leaseEpoch: number;
  answerRevision: number;
  questions: StudentExamQuestion[];
  answers: { questionId: string; answer: ExamAnswer }[];
  contact?: ExamContact;
  attachments?: string[];
  recoveriesRemaining?: number;
};
