import { readExamBody, studentExamRequest } from "@/lib/exams/student-api";
import { examId } from "@/lib/exams/student-contracts";
import { integrityIncidentSchema } from "@/lib/exams/integrity-contracts";
import { reportExamIncident } from "@/lib/exams/student-store";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return studentExamRequest(request, "incident", async (tx, studentId) => {
    const id = examId.safeParse((await context.params).id);
    if (!id.success) return { body: { error: "Not found." }, status: 404 };
    const input = await readExamBody(request, integrityIncidentSchema, 96 * 1024);
    return { body: { receipt: await reportExamIncident(tx, studentId, id.data, input) } };
  });
}
