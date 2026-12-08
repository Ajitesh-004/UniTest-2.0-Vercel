import { z } from "zod";
import { submitExamSchema } from "./completion-contracts";
import { attemptStartSchema, EXAM_RULES_VERSION, examId } from "./student-contracts";

export const EXAM_INTEGRITY_SCHEMA = "005_exam_integrity";
export const integrityEventSchema = z.enum(["fullscreen_exit", "hidden", "copy", "cut", "paste"]);
export type IntegrityEvent = z.infer<typeof integrityEventSchema>;

export const integrityStartSchema = attemptStartSchema.extend({
  preflight: z.strictObject({
    rulesVersion: z.literal(EXAM_RULES_VERSION),
    fullscreenConfirmed: z.literal(true),
    visible: z.literal(true),
  }),
});

export const integrityIncidentSchema = submitExamSchema.extend({
  clientEventId: examId,
  event: integrityEventSchema,
  clientReportedAt: z.iso.datetime().optional(),
});

export type IntegrityIncident = z.infer<typeof integrityIncidentSchema>;
export type IntegritySummary = {
  event: IntegrityEvent;
  reason: string;
  elapsedSeconds: number;
  savedAnswerCount: number;
};
