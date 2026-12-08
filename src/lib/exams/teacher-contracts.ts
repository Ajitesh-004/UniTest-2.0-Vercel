import { z } from "zod";
import { ClassroomIdSchema } from "@/lib/classrooms/consent";
import { examId } from "./student-contracts";

export const TEACHER_EXAM_SCHEMA = "007_teacher_exam_oversight";
export const EXAM_GRADING_RECOVERY_SCHEMA = "008_exam_grading_recovery";
export const MAX_TEACHER_GRADING_CYCLES = 2;
export const gradingRetryMutation = z.strictObject({
  requestKey: examId, reason: z.string().trim().min(1).max(500),
});
export const gradingLabels: Record<string, string> = {
  queued: "Evaluation queued", running: "Evaluation in progress", retry: "Evaluation retry scheduled",
  graded: "Evaluation complete", needs_review: "Needs Review",
};
export type TeacherGradingState = { state: string; remaining: number | null };
export const examConfidentialityNotice = "Keep examination answers and grades confidential while student results are under embargo.";
export const ANALYTICS_MINIMUM = 5;
export const TEACHER_PAGE_SIZE = 15;
export const participationLabels = {
  not_started: "Not started", in_progress: "In progress", normal: "Completed normally",
  integrity: "Integrity auto-submission", interruption: "Interrupted", expired: "Time expired", other: "Other submission",
};
export type ParticipationStatus = keyof typeof participationLabels;
export const incidentReviewLabels = {
  pending: "Pending review", accidental: "Accidental rule violation", technical: "Technical issue",
  insufficient_evidence: "Insufficient evidence", teacher_confirmed_misconduct: "Misconduct confirmed by teacher review",
};
export const reviewMutation = z.strictObject({
  requestKey: examId, incidentId: examId,
  outcome: z.enum(["pending", "accidental", "technical", "insufficient_evidence", "teacher_confirmed_misconduct"]),
  remarks: z.string().trim().max(1000).optional(),
});
export const assignmentMutation = z.strictObject({
  action: z.enum(["close", "cancel", "archive"]), requestKey: examId, confirmed: z.literal(true),
});
const pagination = z.strictObject({
  page: z.coerce.number().int().min(1).max(100).default(1),
  q: z.string().trim().max(100).optional(),
  classroom: ClassroomIdSchema.optional(),
});
export const assignmentQuery = pagination.extend({
  status: z.enum(["upcoming", "available", "closed", "cancelled", "archived"]).optional(),
});
export const submissionQuery = pagination.extend({
  after: examId.optional(),
  status: z.enum(["not_started", "in_progress", "normal", "integrity", "interruption", "expired", "other"]).optional(),
  sort: z.enum(["name", "recent", "score"]).default("name"),
});
export type SubmissionQuery = z.infer<typeof submissionQuery>;
export type AssignmentQuery = z.infer<typeof assignmentQuery>;

export type TeacherAssignment = {
  id: string; title: string; sourcePaper: string; publishedAt: string; availableAt: string; closesAt: string;
  durationMinutes: number; maximumMarks: number; state: "published" | "closed" | "archived" | "cancelled";
  status: "upcoming" | "available" | "closed" | "archived" | "cancelled"; classrooms: { id: string; name: string }[];
};
export type TeacherSubmission = {
  id: string; name: string; classroom: string; classroomId: string; status: ParticipationStatus;
  attemptId: string | null; attemptNumber: number | null; startedAt: string | null; submittedAt: string | null;
  reason: string | null; savedCount: number | null; grading: string | null; release: string | null;
  score: { awarded: number; possible: number } | null; integrity: boolean; retakes: number;
};

export type ExamStatistics = {
  participants: number;
  participationRate: number;
  completionRate: number;
  completion: { submitted: number; latestFinalized: number; active: number; graded: number };
  counts: Record<ParticipationStatus, number>;
  progress: { pending: number; review: number; outstandingGrants: number; released: number; awaitingRelease: number };
  gradedAttempts: number | null;
  scoredStudents: number | null;
  scores: { average: number; median: number; lowest: number; highest: number; distribution: number[] } | null;
  completionTime: { samples: number; seconds: number } | null;
  questions: { id: string; number: number; students: number | null; percent: number | null }[];
  incidents: Record<string, number> | null;
  interruptions: number | null;
  retakeAttempts: number | null;
};
