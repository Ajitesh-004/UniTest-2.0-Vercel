import { studentExamRequest } from "@/lib/exams/student-api";
import { examId } from "@/lib/exams/student-contracts";
import { readExamResult } from "@/lib/exams/result-store";
import { formatMcqOption, getMcqAnswerDisplay } from "@/lib/evaluation/mcq-display";
import type { ExamResult } from "@/lib/exams/completion-contracts";

export const runtime = "nodejs";

function resultText(result: ExamResult) {
  return [
    result.receipt.title, `Score: ${result.awardedMarks} / ${result.totalMarks}`, `Released: ${result.releasedAt}`,
    ...result.questions.flatMap((question, index) => [
      "", `${index + 1}. ${question.text}`,
      ...question.options.map(formatMcqOption),
      `Your answer: ${(question.options.length && question.evaluation.studentResponse
        ? getMcqAnswerDisplay(question.options, question.evaluation.studentResponse).label : question.evaluation.studentResponse) || "Unanswered"}`,
      `Correct or model answer: ${question.options.length
        ? getMcqAnswerDisplay(question.options, question.correctAnswer).label : question.correctAnswer}`,
      `Marks: ${question.evaluation.marksAwarded} / ${question.evaluation.maxMarks}`,
      question.evaluation.constructiveFeedback, question.evaluation.recommendedRevision,
    ]),
  ].join("\n");
}

export async function GET(request: Request, context: { params: Promise<{ id: string; view: string }> }) {
  return studentExamRequest(request, "read", async (tx, studentId) => {
    const { id, view } = await context.params;
    if (!examId.safeParse(id).success || !["status", "details", "export"].includes(view)) {
      return { body: { error: "Not found." }, status: 404 };
    }
    const { status, result } = await readExamResult(tx, studentId, id, view !== "status");
    if (view === "status") return { body: { status } };
    if (!result) return { body: { error: "Examination results are locked.", code: "EXAM_RESULT_LOCKED" }, status: 409 };
    return { body: view === "export" ? resultText(result) : { result } };
  });
}
