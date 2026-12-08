import { readExamBody, studentExamRequest } from "@/lib/exams/student-api";
import { answerSaveSchema, examId } from "@/lib/exams/student-contracts";
import { getExamAttempt, saveExamAnswer } from "@/lib/exams/student-store";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  return studentExamRequest(request, "read", async (tx, studentId) => {
    const id = examId.safeParse((await context.params).id);
    if (!id.success) return { body: { error: "Not found." }, status: 404 };
    return { body: { attempt: await getExamAttempt(tx, studentId, id.data) } };
  });
}

export async function PATCH(request: Request, context: Context) {
  return studentExamRequest(request, "save", async (tx, studentId) => {
    const id = examId.safeParse((await context.params).id);
    if (!id.success) return { body: { error: "Not found." }, status: 404 };
    return { body: await saveExamAnswer(tx, studentId, id.data, await readExamBody(request, answerSaveSchema, 96 * 1024)) };
  });
}
