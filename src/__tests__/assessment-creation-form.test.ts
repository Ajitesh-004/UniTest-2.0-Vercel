import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import CreateAssessmentPage from "@/app/create/page";
import {
  AssessmentGenerationMetadataSchema,
  GenerationRequestSchema,
  QUESTION_TYPES_REQUIRED,
} from "@/lib/schemas";

const viewer = vi.hoisted(() => ({ role: "student", emailVerified: true }));
const classroomFixtures = vi.hoisted(() => ({ enrollments: [] as unknown[] }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/layout/AppShell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/providers/AuthProvider", () => ({
  useAuth: () => ({ user: viewer, authLoading: false }),
}));
vi.mock("@/components/providers/ToastProvider", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));
vi.mock("@/components/providers/WorkspaceProvider", () => ({
  useWorkspace: () => ({ saveGeneratedAssessment: vi.fn(), studentEnrollments: classroomFixtures.enrollments }),
}));

describe("New assessment creation", () => {
  it.each(["student", "teacher"])("renders required, initially empty fields for %s", (role) => {
    viewer.role = role;
    const html = renderToStaticMarkup(createElement(CreateAssessmentPage));
    const subject = html.match(/<input[^>]+id="subject-field"[^>]*>/)?.[0];
    const level = html.match(/<select[^>]+id="level-field"[^>]*>/)?.[0];
    const submit = html.match(/<button[^>]+type="submit"[^>]*>/)?.[0];
    expect(subject).toContain('value=""');
    expect(subject).toContain("required");
    expect(subject).toContain('placeholder="Enter a subject"');
    expect(level).toContain("required");
    expect(html).toMatch(/<option(?=[^>]*value="")(?=[^>]*selected)[^>]*>Select education level<\/option>/);
    expect(submit).toContain("disabled");
    expect(html).toContain('type="reset"');
    expect(html).toContain("Question Formats (required)");
    expect(html).toContain("Select at least one question type.");
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(5);
    expect(html).not.toContain('aria-pressed="true"');
  });

  it("defaults to private practice and only offers classrooms with current consent", () => {
    viewer.role = "student";
    classroomFixtures.enrollments = [
      { id: "one", classroomId: "cls_allowed", classroomName: "Allowed Class", teacherName: "Instructor", consent: { granted: true, policyVersion: 1 } },
      { id: "two", classroomId: "cls_legacy", classroomName: "Legacy Class", shareAssessments: true },
      { id: "three", classroomId: "cls_withdrawn", classroomName: "Withdrawn Class", consent: { granted: false, policyVersion: 1 } },
    ];
    try {
      const html = renderToStaticMarkup(createElement(CreateAssessmentPage));
      expect(html).toMatch(/<option(?=[^>]*value="")(?=[^>]*selected)[^>]*>Only me/);
      expect(html).toContain("Allowed Class");
      expect(html).not.toMatch(/Legacy Class|Withdrawn Class/);
    } finally {
      classroomFixtures.enrollments = [];
    }
  });

  it.each([
    { subject: "", academicLevel: "" },
    { subject: "  ", academicLevel: "High School" },
    { subject: "Botany", academicLevel: "" },
  ])("requires both metadata fields for the shared submission gate (%#)", (values) => {
    expect(AssessmentGenerationMetadataSchema.safeParse(values).success).toBe(false);
  });

  it("accepts an explicit custom subject with an education level", () => {
    expect(AssessmentGenerationMetadataSchema.parse({
      subject: "  Marine Ecology  ", academicLevel: "High School",
    })).toEqual({ subject: "Marine Ecology", academicLevel: "High School" });
  });

  it("preserves the form errors for missing and malformed fields", () => {
    for (const input of [{}, { subject: null, academicLevel: 9 }]) {
      const result = AssessmentGenerationMetadataSchema.safeParse(input);
      expect(result.error?.issues).toMatchObject([
        { path: ["subject"], message: "Enter a subject." },
        { path: ["academicLevel"], message: "Select an education level." },
      ]);
    }

    const metadata = { subject: "Biology", academicLevel: "High School" };
    for (const questionTypes of [undefined, []]) {
      const result = GenerationRequestSchema.safeParse({ ...metadata, questionTypes });
      expect(result.error?.issues).toMatchObject([
        { path: ["questionTypes"], message: QUESTION_TYPES_REQUIRED },
      ]);
    }
    for (const questionTypes of ["mcq", null]) {
      const result = GenerationRequestSchema.safeParse({ ...metadata, questionTypes });
      expect(result.error?.issues).toMatchObject([
        { path: ["questionTypes"], message: "Question types must be a list of supported formats." },
      ]);
    }
  });

  it("applies generation defaults, deduplicates formats, and strips unknown fields", () => {
    expect(GenerationRequestSchema.parse({
      subject: "  Biology ",
      academicLevel: " High School ",
      questionTypes: ["mcq", "short_answer", "mcq"],
      ignoredField: "fixture",
    })).toEqual({
      subject: "Biology",
      academicLevel: "High School",
      questionTypes: ["mcq", "short_answer"],
      mode: "student",
      questionCount: 6,
      durationMinutes: 20,
      difficultyFocus: "balanced",
      bloomLevels: ["understand", "apply", "analyze"],
      sharedWithClassroom: false,
    });
  });
});
