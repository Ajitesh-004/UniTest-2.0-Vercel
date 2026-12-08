import { z } from "zod";
import { integrityStartSchema } from "./integrity-contracts";
import { examId, writerClaimSchema } from "./student-contracts";

export const EXAM_RECOVERY_SCHEMA = "006_exam_recovery_retakes";
export const EXAM_CONTACT_MS = 15_000;
export const EXAM_INTERRUPTED_MS = 45_000;
export const EXAM_RECOVERY_MS = 120_000;
export const EXAM_MAX_RECOVERIES = 2;
export const EXAM_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const EXAM_ATTACHMENT_TOTAL = 6 * 1024 * 1024;
export const EXAM_ATTACHMENT_COUNT = 5;
export const EXAM_RETAKE_CUMULATIVE_LIMIT = 3;
export const EXAM_RETAKE_CAP_MS = 48 * 60 * 60 * 1000;

export const heartbeatSchema = z.strictObject({
  writerKey: examId, leaseEpoch: z.number().int().positive(),
});
export const recoverExamSchema = writerClaimSchema.extend({ preflight: integrityStartSchema.shape.preflight });
export const attachmentSchema = heartbeatSchema.extend({
  expectedRevision: z.number().int().nonnegative(),
  questionId: z.string().min(1).max(256),
  file: z.strictObject({
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    base64Data: z.string().min(8).max(Math.ceil(EXAM_ATTACHMENT_BYTES / 3) * 4),
  }).nullable(),
});
export const retakeGrantSchema = z.strictObject({
  action: z.literal("grant"), requestKey: examId, assignmentId: examId, participationId: examId,
  extraAttempts: z.number().int().min(1).max(EXAM_RETAKE_CUMULATIVE_LIMIT).default(1),
  reason: z.string().trim().min(1).max(500), remarks: z.string().trim().max(1000).optional(),
  expiresAt: z.iso.datetime().optional(),
});
export const retakeRevokeSchema = z.strictObject({ action: z.literal("revoke"), assignmentId: examId, grantId: examId });

export type ExamAttachmentInput = z.infer<typeof attachmentSchema>;
export type ExamHeartbeat = z.infer<typeof heartbeatSchema>;
export type ExamRetakeRequest = z.infer<typeof retakeGrantSchema> | z.infer<typeof retakeRevokeSchema>;
export type ExamRetake = { id: string; remaining: number; expiresAt: string; remarks: string | null };
export type ExamContact = {
  state: "in_progress" | "interrupted";
  serverNow: string;
  deadlineAt: string;
  lastSeenAt: string;
  recoverAt: string;
  recoveryUntil: string;
};
