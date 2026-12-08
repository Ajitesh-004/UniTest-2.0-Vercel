import { z } from "zod";
import { ClassroomIdSchema } from "@/lib/classrooms/consent";
import { AssessmentSchema, type Assessment } from "@/lib/schemas";

export const examPublicationSchema = z.strictObject({
  paperId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  paperRevision: z.string().regex(/^[0-9a-f]{64}$/),
  publicationKey: z.uuid(),
  classroomIds: z.array(ClassroomIdSchema).min(1).max(20)
    .refine(ids => new Set(ids).size === ids.length, "Select each classroom once."),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(1000).default(""),
  instructions: z.string().trim().max(4000).default(""),
  availableAt: z.iso.datetime(),
  closesAt: z.iso.datetime(),
  durationMinutes: z.number().int().min(1).max(240),
  maxAttempts: z.number().int().min(1).max(5).default(1),
}).refine(input => Date.parse(input.closesAt) - Date.parse(input.availableAt) >= input.durationMinutes * 60_000, {
  message: "The assignment window must be at least as long as the exam duration.",
  path: ["closesAt"],
});

export type ExamPublication = z.infer<typeof examPublicationSchema>;

// This is shared with the editor so it can confirm the exact revision being published.
export const examPaperSnapshotSchema = AssessmentSchema.pick({
  title: true, subject: true, academicLevel: true, questions: true, extractedConcepts: true, totalMarks: true,
}).transform(({ title, subject, academicLevel, questions, extractedConcepts, totalMarks }) =>
  ({ title, subject, academicLevel, questions, extractedConcepts, totalMarks }));

export function paperSnapshot(paper: Assessment) {
  const { title, subject, academicLevel, questions, extractedConcepts, totalMarks } = examPaperSnapshotSchema.parse(paper);
  return { title, subject, academicLevel, questions, extractedConcepts, totalMarks };
}

export type PublishedAssignment = {
  id: string;
  title: string;
  description: string;
  instructions: string;
  classroomIds: string[];
  availableAt: string;
  closesAt: string;
  publishedAt: string;
  durationMinutes: number;
  maxAttempts: number;
  questionCount: number;
  maxMarks: number;
  state: "published" | "closed" | "archived" | "cancelled";
};

export function assignmentStatus(assignment: PublishedAssignment, now: number) {
  if (assignment.state !== "published") return assignment.state;
  if (now >= Date.parse(assignment.closesAt)) return "closed";
  return now < Date.parse(assignment.availableAt) ? "upcoming" : "available";
}
