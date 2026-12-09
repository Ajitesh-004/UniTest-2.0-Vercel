import { readExamBody, studentExamRequest } from "@/lib/exams/student-api";
import { examId } from "@/lib/exams/student-contracts";
import { integrityStartSchema } from "@/lib/exams/integrity-contracts";
import { startExamAttempt } from "@/lib/exams/student-store";
import { hostedExamPreview } from "@/lib/exams/hosted-config";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return studentExamRequest(request, "start", async (tx, studentId) => {
    const id = examId.safeParse((await context.params).id);
    if (!id.success) return { body: { error: "Not found." }, status: 404 };
    const input = await readExamBody(request, integrityStartSchema);
    const body = await startExamAttempt(tx, studentId, id.data, input, true, hostedExamPreview(request.url) ?? undefined);
    return { body, status: body.replayed ? 200 : 201 };
  });
}
