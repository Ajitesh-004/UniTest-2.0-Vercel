import { studentExamRequest } from "@/lib/exams/student-api";
import { examId } from "@/lib/exams/student-contracts";
import { discoverAssignments } from "@/lib/exams/student-store";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return studentExamRequest(request, "read", async (tx, studentId) => {
    const id = examId.safeParse((await context.params).id);
    if (!id.success) return { body: { error: "Not found." }, status: 404 };
    const [assignment] = await discoverAssignments(tx, studentId, id.data);
    return { body: { assignment } };
  });
}
