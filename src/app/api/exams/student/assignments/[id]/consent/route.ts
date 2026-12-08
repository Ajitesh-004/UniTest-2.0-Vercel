import { readExamBody, studentExamRequest } from "@/lib/exams/student-api";
import { consentActionSchema, examId } from "@/lib/exams/student-contracts";
import { changeExamConsent } from "@/lib/exams/student-store";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return studentExamRequest(request, "consent", async (tx, studentId) => {
    const id = examId.safeParse((await context.params).id);
    if (!id.success) return { body: { error: "Not found." }, status: 404 };
    return { body: await changeExamConsent(tx, studentId, id.data, await readExamBody(request, consentActionSchema)) };
  });
}
